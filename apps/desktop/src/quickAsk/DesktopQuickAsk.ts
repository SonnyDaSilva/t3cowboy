import type {
  ClientSettings,
  DesktopQuickAskBounds,
  DesktopQuickAskEvent,
  DesktopQuickAskLayout,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { QUICK_ASK_EVENT_CHANNEL } from "../ipc/channels.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import { isSameOriginRendererNavigation } from "../window/DesktopWindow.ts";
import { attachMacGlass, type MacGlass, type MacGlassShape } from "./MacGlass.ts";

const QUICK_ASK_ACCELERATOR = "Alt+Space";
const QUICK_ASK_WIDTH = 720;
const QUICK_ASK_INITIAL_HEIGHT = 96;
const QUICK_ASK_MIN_HEIGHT = 64;
const QUICK_ASK_MIN_WIDTH = 400;
const QUICK_ASK_EXPANDED_HEIGHT = 640;
/** How far down the screen the pill first appears, as a share of the work area. */
const QUICK_ASK_INITIAL_TOP = 0.22;

export class DesktopQuickAsk extends Context.Service<
  DesktopQuickAsk,
  {
    readonly initialize: Effect.Effect<void>;
    readonly configure: (settings: ClientSettings) => Effect.Effect<void>;
    readonly hide: Effect.Effect<void>;
    readonly setLayout: (layout: DesktopQuickAskLayout) => Effect.Effect<void>;
    readonly resize: (bounds: DesktopQuickAskBounds) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/quickAsk/DesktopQuickAsk") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const electronShell = yield* ElectronShell.ElectronShell;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const applicationUrl = getDesktopUrl(environment.isDevelopment);

  let window: Electron.BrowserWindow | null = null;
  let registered = false;
  let expanded = false;
  /** The conversation's height, kept from the last time it was dragged. */
  let expandedHeight = QUICK_ASK_EXPANDED_HEIGHT;
  let glass: MacGlass | null = null;
  /** The page can report its shape before the glass is attached. */
  let glassShape: MacGlassShape | null = null;

  const liveWindow = () => (window !== null && !window.isDestroyed() ? window : null);

  const send = (target: Electron.BrowserWindow, event: DesktopQuickAskEvent) => {
    if (!target.isDestroyed()) target.webContents.send(QUICK_ASK_EVENT_CHANNEL, event);
  };

  const createWindow = Effect.fn("desktop.quickAsk.createWindow")(function* () {
    const display = Electron.screen.getDisplayNearestPoint(Electron.screen.getCursorScreenPoint());
    const created = yield* electronWindow.create(
      {
        width: QUICK_ASK_WIDTH,
        height: QUICK_ASK_INITIAL_HEIGHT,
        x: Math.round(display.workArea.x + (display.workArea.width - QUICK_ASK_WIDTH) / 2),
        y: Math.round(display.workArea.y + display.workArea.height * QUICK_ASK_INITIAL_TOP),
        show: false,
        frame: false,
        transparent: true,
        // The page draws its own rounded surface and shadow inside the transparent window.
        hasShadow: false,
        backgroundColor: "#00000000",
        alwaysOnTop: true,
        resizable: false,
        fullscreenable: false,
        maximizable: false,
        minimizable: false,
        skipTaskbar: true,
        title: environment.displayName,
        // A panel takes the keyboard over a full-screen app without activating the main window.
        ...(environment.platform === "darwin" ? { type: "panel" as const } : {}),
        webPreferences: {
          preload: environment.preloadPath,
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
      { auxiliary: true, appRenderer: true },
    );
    created.setAlwaysOnTop(true, environment.platform === "darwin" ? "floating" : "normal");
    if (environment.platform === "darwin") {
      created.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        // Electron's temporary UIElement transformation would remove the app from the Dock.
        skipTransformProcessType: true,
      });
    }
    created.webContents.setWindowOpenHandler(({ url }) => {
      if (Option.isSome(ElectronShell.parseWebExternalUrl(url))) {
        void runPromise(electronShell.openExternal(url));
      }
      return { action: "deny" };
    });
    created.webContents.on("will-navigate", (event, url) => {
      if (isSameOriginRendererNavigation({ applicationUrl, navigationUrl: url })) return;
      event.preventDefault();
      if (Option.isSome(ElectronShell.parseSafeExternalUrl(url))) {
        void runPromise(electronShell.openExternal(url));
      }
    });
    // Caught here because the app menu would otherwise send Cmd+N to the main window and Cmd+H
    // would hide the whole app.
    created.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.alt || input.shift) return;
      if (!(environment.platform === "darwin" ? input.meta : input.control)) return;
      const key = input.key.toLowerCase();
      if (key === "n") send(created, "new");
      else if (key === "h") send(created, "history");
      else if (key === "w") created.hide();
      else return;
      event.preventDefault();
    });
    expanded = false;
    glass = null;
    glassShape = null;
    created.once("closed", () => {
      if (window !== created) return;
      window = null;
      glass = null;
    });
    void created.loadURL(`${applicationUrl}#/quick-ask`).catch(() => undefined);
    window = created;
    if (environment.platform === "darwin") {
      yield* Effect.promise(() => attachMacGlass(created)).pipe(
        Effect.tap((attached) =>
          Effect.sync(() => {
            if (window !== created) return;
            glass = attached;
            if (glassShape !== null) attached.setShape(glassShape);
          }),
        ),
        Effect.catchDefect((error) =>
          Effect.logWarning("Could not blur behind the quick ask window.", { error }),
        ),
      );
    }
    return created;
  });

  const toggle = Effect.gen(function* () {
    const existing = liveWindow();
    if (existing !== null && existing.isVisible() && existing.isFocused()) {
      existing.hide();
      return;
    }
    const target = existing ?? (yield* createWindow());
    target.show();
    target.focus();
    send(target, "shown");
  }).pipe(
    Effect.catch((error) => Effect.logWarning("Could not open the quick ask window.", { error })),
    Effect.withSpan("desktop.quickAsk.toggle"),
  );

  const configure = Effect.fn("desktop.quickAsk.configure")(function* (settings: ClientSettings) {
    if (settings.quickAskEnabled === registered) return;
    if (!settings.quickAskEnabled) {
      Electron.globalShortcut.unregister(QUICK_ASK_ACCELERATOR);
      registered = false;
      liveWindow()?.destroy();
      return;
    }
    registered = Electron.globalShortcut.register(
      QUICK_ASK_ACCELERATOR,
      () => void runPromise(toggle),
    );
    if (!registered) {
      yield* Effect.logWarning("Another app holds the quick ask shortcut.", {
        accelerator: QUICK_ASK_ACCELERATOR,
      });
    }
  });

  /** Sets the height keeping the top edge, or the bottom edge, where it is, as long as it fits. */
  const setHeight = (target: Electron.BrowserWindow, height: number, keep: "top" | "bottom") => {
    const bounds = target.getBounds();
    const { workArea } = Electron.screen.getDisplayMatching(bounds);
    const next = Math.round(Math.min(Math.max(height, QUICK_ASK_MIN_HEIGHT), workArea.height));
    const wanted = keep === "top" ? bounds.y : bounds.y + bounds.height - next;
    const y = Math.max(workArea.y, Math.min(wanted, workArea.y + workArea.height - next));
    if (next === bounds.height && y === bounds.y) return;
    target.setBounds({ ...bounds, y, height: next });
  };

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (registered) Electron.globalShortcut.unregister(QUICK_ASK_ACCELERATOR);
    }),
  );

  return DesktopQuickAsk.of({
    initialize: clientSettings.get.pipe(
      Effect.flatMap((stored) =>
        configure(Option.getOrElse(stored, () => DEFAULT_CLIENT_SETTINGS)),
      ),
      Effect.ignore,
    ),
    configure,
    hide: Effect.sync(() => liveWindow()?.hide()),
    setLayout: Effect.fn("desktop.quickAsk.setLayout")(function* (layout) {
      yield* Effect.annotateCurrentSpan({ mode: layout.mode });
      const target = liveWindow();
      if (target === null) return;
      const shape = {
        margin: layout.margin,
        radius: layout.radius,
        height: layout.mode === "pill" ? layout.surfaceHeight : null,
      };
      glassShape = shape;
      // Between pill and conversation the bottom edge stays put, so the conversation's composer
      // opens where the pill was and folds back into it.
      if (layout.mode === "expanded") {
        if (expanded) return;
        expanded = true;
        setHeight(target, expandedHeight, "bottom");
        glass?.setShape(shape);
        return;
      }
      const collapsing = expanded;
      if (collapsing) expandedHeight = target.getBounds().height;
      expanded = false;
      setHeight(target, layout.height, collapsing ? "bottom" : "top");
      glass?.setShape(shape);
    }),
    resize: Effect.fn("desktop.quickAsk.resize")(function* (bounds) {
      yield* Effect.annotateCurrentSpan({ width: bounds.width, height: bounds.height });
      const target = liveWindow();
      if (target === null) return;
      const current = target.getBounds();
      const { workArea } = Electron.screen.getDisplayMatching(current);
      const width = Math.round(
        Math.min(Math.max(bounds.width, QUICK_ASK_MIN_WIDTH), workArea.width),
      );
      const height = expanded
        ? Math.round(Math.min(Math.max(bounds.height, QUICK_ASK_MIN_HEIGHT), workArea.height))
        : current.height;
      target.setBounds({
        x: Math.round(bounds.x),
        y: expanded ? Math.round(bounds.y) : current.y,
        width,
        height,
      });
    }),
  });
});

export const layer = Layer.effect(DesktopQuickAsk, make);
