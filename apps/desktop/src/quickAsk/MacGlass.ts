import type * as Electron from "electron";

/** A rounded rectangle inside the window, in points from its left, right and top edges. */
export interface MacGlassShape {
  readonly margin: number;
  readonly radius: number;
  /** Null keeps `margin` below too, so the shape follows the window's height. */
  readonly height: number | null;
}

export interface MacGlass {
  readonly setShape: (shape: MacGlassShape) => void;
}

// AppKit/NSVisualEffectView.h, NSView.h and NSGraphics.h
const MATERIAL_FULL_SCREEN_UI = 15;
const BLENDING_BEHIND_WINDOW = 0;
const STATE_ACTIVE = 1;
const VIEW_WIDTH_SIZABLE = 2;
const VIEW_MIN_Y_MARGIN = 8;
const VIEW_HEIGHT_SIZABLE = 16;
const WINDOW_BELOW = -1;

type ObjcApi = Awaited<ReturnType<typeof openObjc>>;
let objc: Promise<ObjcApi> | undefined;

async function openObjc() {
  const koffi = (await import("koffi")).default;
  const runtime = koffi.load("/usr/lib/libobjc.A.dylib");
  const rect = koffi.struct({ x: "double", y: "double", width: "double", height: "double" });
  const getClass = runtime.func("objc_getClass", "uintptr_t", ["str"]);
  const selector = runtime.func("sel_registerName", "uintptr_t", ["str"]);
  // objc_msgSend must be called with the exact signature of the method it reaches.
  const send = (result: string, ...args: Array<string | typeof rect>) => {
    const call = runtime.func("objc_msgSend", result, ["uintptr_t", "uintptr_t", ...args]);
    return (target: bigint, name: string, ...values: ReadonlyArray<unknown>) =>
      call(target, selector(name), ...values);
  };
  return {
    getClass: (name: string) => BigInt(getClass(name)),
    get: send("uintptr_t"),
    run: send("void"),
    setInteger: send("void", "long"),
    setBool: send("void", "bool"),
    setDouble: send("void", "double"),
    setRect: send("void", rect),
    addSubview: send("void", "uintptr_t", "long", "uintptr_t"),
  };
}

/**
 * Blurs what is behind part of a transparent window. Electron's `vibrancy` always covers the whole
 * window with its own corner radius, and CSS only blurs content of the page itself.
 */
export async function attachMacGlass(window: Electron.BrowserWindow): Promise<MacGlass> {
  const api = await (objc ??= openObjc());
  if (window.isDestroyed()) return { setShape: () => {} };
  const contentView = window.getNativeWindowHandle().readBigUInt64LE();
  const view = BigInt(
    api.get(BigInt(api.get(api.getClass("NSVisualEffectView"), "alloc")), "init"),
  );
  api.setInteger(view, "setMaterial:", MATERIAL_FULL_SCREEN_UI);
  api.setInteger(view, "setBlendingMode:", BLENDING_BEHIND_WINDOW);
  api.setInteger(view, "setState:", STATE_ACTIVE);
  api.setBool(view, "setWantsLayer:", true);
  const layer = BigInt(api.get(view, "layer"));
  api.setBool(layer, "setMasksToBounds:", true);
  api.addSubview(contentView, "addSubview:positioned:relativeTo:", view, WINDOW_BELOW, 0n);
  // The content view retains it from here, and releases it with the window.
  api.run(view, "release");

  return {
    setShape: ({ margin, radius, height }) => {
      if (window.isDestroyed()) return;
      const bounds = window.getContentBounds();
      const width = Math.max(0, bounds.width - margin * 2);
      const shapeHeight = Math.max(0, height ?? bounds.height - margin * 2);
      api.setInteger(
        view,
        "setAutoresizingMask:",
        VIEW_WIDTH_SIZABLE | (height === null ? VIEW_HEIGHT_SIZABLE : VIEW_MIN_Y_MARGIN),
      );
      api.setRect(view, "setFrame:", {
        x: margin,
        // AppKit measures from the bottom.
        y: bounds.height - margin - shapeHeight,
        width,
        height: shapeHeight,
      });
      api.setDouble(layer, "setCornerRadius:", Math.min(radius, width / 2, shapeHeight / 2));
    },
  };
}
