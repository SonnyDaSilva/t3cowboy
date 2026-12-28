import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ModelSelection, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { isMacPlatform } from "@t3tools/shared/keybindingMatching";
import { createModelSelection } from "@t3tools/shared/model";
import * as Option from "effect/Option";
import { msg, useGT, useMessages } from "gt-react";
import {
  ArrowUpIcon,
  HistoryIcon,
  PaperclipIcon,
  SquarePenIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import { ComposerHandleContext } from "../../composerHandleContext";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { observeResize } from "../../lib/observeResize";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { cn, newMessageId, newThreadId } from "../../lib/utils";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useQuietThreadShell, useQuietThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { usePreparedConnection } from "../../state/session";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import ChatView from "../ChatView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import {
  clipboardHtmlImageContent,
  environmentFileAttachmentBytes,
  fileAttachmentStagingLimit,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { makeWorkspaceFileDropHandlers } from "../chat/workspaceFileDrop";
import { scheduledTaskDefaultModel } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import { QuickAskAttachments } from "./QuickAskAttachments";
import { useQuickAskDraft, type QuickAskDraft } from "./useQuickAskDraft";

/** Transparent margin around the surface, where its shadow is drawn. */
const WINDOW_MARGIN = 12;
/** Room for the model list, which would otherwise be clipped by the pill-sized window. */
const PICKER_WINDOW_HEIGHT = 480;
const MIN_WINDOW_WIDTH = 400;
const MIN_EXPANDED_WINDOW_HEIGHT = 320;

function focusConversationComposer() {
  document.querySelector<HTMLElement>('[data-side-chat-pane] [contenteditable="true"]')?.focus();
}

/** Sizes the desktop window to the pill, or to the conversation once there is one. */
function useQuickAskWindowLayout(
  surfaceRef: RefObject<HTMLDivElement | null>,
  expanded: boolean,
  pickerOpen: boolean,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resizes the desktop window, which lives outside React, to fit the pill
  useEffect(() => {
    const bridge = window.desktopBridge;
    const surface = surfaceRef.current;
    if (!bridge || !surface) return;
    const report = () => {
      const glass = {
        margin: WINDOW_MARGIN,
        radius: Number.parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0,
      };
      const surfaceHeight = surface.offsetHeight;
      void bridge.setQuickAskLayout(
        expanded
          ? { mode: "expanded", ...glass }
          : {
              mode: "pill",
              height: pickerOpen ? PICKER_WINDOW_HEIGHT : surfaceHeight + WINDOW_MARGIN * 2,
              surfaceHeight,
              ...glass,
            },
      );
    };
    report();
    return expanded ? undefined : observeResize(surface, report);
  }, [expanded, pickerOpen, surfaceRef]);
}

type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const RESIZE_HANDLE_CLASSES: Record<ResizeEdge, string> = {
  n: "inset-x-4 top-0 h-3.5 cursor-ns-resize",
  s: "inset-x-4 bottom-0 h-3.5 cursor-ns-resize",
  e: "inset-y-4 right-0 w-3.5 cursor-ew-resize",
  w: "inset-y-4 left-0 w-3.5 cursor-ew-resize",
  ne: "top-0 right-0 size-4 cursor-nesw-resize",
  nw: "top-0 left-0 size-4 cursor-nwse-resize",
  se: "right-0 bottom-0 size-4 cursor-nwse-resize",
  sw: "bottom-0 left-0 size-4 cursor-nesw-resize",
};

/** Drags the window's edges from the transparent margin around the surface. */
function startWindowResize(event: ReactPointerEvent<HTMLDivElement>, edge: ResizeEdge) {
  const bridge = window.desktopBridge;
  if (!bridge || event.button !== 0) return;
  event.preventDefault();
  const handle = event.currentTarget;
  handle.setPointerCapture(event.pointerId);
  const start = {
    pointerX: event.screenX,
    pointerY: event.screenY,
    x: window.screenX,
    y: window.screenY,
    width: window.outerWidth,
    height: window.outerHeight,
  };
  let frame = 0;
  let next = { x: start.x, y: start.y, width: start.width, height: start.height };
  const onMove = (move: PointerEvent) => {
    const dx = move.screenX - start.pointerX;
    const dy = move.screenY - start.pointerY;
    let { x, y, width, height } = start;
    if (edge.includes("e")) width = Math.max(MIN_WINDOW_WIDTH, start.width + dx);
    if (edge.includes("w")) {
      width = Math.max(MIN_WINDOW_WIDTH, start.width - dx);
      x = start.x + start.width - width;
    }
    if (edge.includes("s")) height = Math.max(MIN_EXPANDED_WINDOW_HEIGHT, start.height + dy);
    if (edge.includes("n")) {
      height = Math.max(MIN_EXPANDED_WINDOW_HEIGHT, start.height - dy);
      y = start.y + start.height - height;
    }
    next = { x, y, width, height };
    // One move per frame keeps the IPC traffic to what the screen can show.
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      void bridge.resizeQuickAsk(next);
    });
  };
  const onEnd = () => {
    handle.removeEventListener("pointermove", onMove);
    handle.removeEventListener("lostpointercapture", onEnd);
  };
  handle.addEventListener("pointermove", onMove);
  handle.addEventListener("lostpointercapture", onEnd);
}

function QuickAskResizeHandles({ expanded }: { readonly expanded: boolean }) {
  const edges: ReadonlyArray<ResizeEdge> = expanded
    ? ["n", "s", "e", "w", "ne", "nw", "se", "sw"]
    : ["e", "w"];
  return edges.map((edge) => (
    <div
      key={edge}
      aria-hidden
      className={cn("absolute z-10 [-webkit-app-region:no-drag]", RESIZE_HANDLE_CLASSES[edge])}
      onPointerDown={(event) => startWindowResize(event, edge)}
    />
  ));
}

export function QuickAskPage() {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, scratchWorkspaceRootFor } = useScratchProject();
  const environmentId = scratchEnvironmentId(primaryEnvironmentId);
  const [threadId, setThreadId] = useState<ThreadId | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Held here so the model chosen for one question is still chosen for the next.
  const [pickedModel, setPickedModel] = useState<ModelSelection | null>(null);
  const draft = useQuickAskDraft();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const pillInputRef = useRef<HTMLTextAreaElement>(null);
  const expanded = historyOpen || threadId !== null;
  const inDesktopWindow = window.desktopBridge !== undefined;
  // Only macOS blurs what is behind the window; see-through without a blur is hard to read.
  const glass = inDesktopWindow && isMacPlatform(navigator.platform);
  useQuickAskWindowLayout(surfaceRef, expanded, pickerOpen);

  const startNew = () => {
    setHistoryOpen(false);
    setThreadId(null);
  };
  const hide = () => void window.desktopBridge?.hideQuickAsk();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the desktop window's shortcuts and its reveal, which arrive over IPC
  useEffect(
    () =>
      window.desktopBridge?.onQuickAskEvent((event) => {
        if (event === "new") {
          setHistoryOpen(false);
          setThreadId(null);
        } else if (event === "history") {
          setHistoryOpen((open) => !open);
        } else if (pillInputRef.current) {
          pillInputRef.current.focus();
        } else {
          focusConversationComposer();
        }
      }),
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape is a window-level key: it reaches here only when nothing inside the page used it
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (historyOpen) setHistoryOpen(false);
      else void window.desktopBridge?.hideQuickAsk();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [historyOpen]);

  const threadRef =
    environmentId !== null && threadId !== null ? scopeThreadRef(environmentId, threadId) : null;

  return (
    <div
      className={cn(
        "relative flex flex-col",
        // A browser tab has no window to size, so the page lays the same surface out itself.
        inDesktopWindow ? "h-dvh" : "mx-auto mt-[10vh] w-full max-w-[720px]",
        !inDesktopWindow && expanded && "h-[640px]",
      )}
      style={{ padding: WINDOW_MARGIN }}
    >
      {inDesktopWindow ? <QuickAskResizeHandles expanded={expanded} /> : null}
      <div
        ref={surfaceRef}
        className={cn(
          "flex min-h-0 flex-col overflow-hidden border text-foreground shadow-lg",
          glass
            ? "border-foreground/12 bg-background/80 inset-shadow-control-highlight [@media(prefers-reduced-transparency:reduce)]:bg-background"
            : "border-border bg-background",
          expanded ? "flex-1 rounded-2xl" : "rounded-4xl",
        )}
      >
        {expanded ? (
          <header className="drag-region flex h-11 shrink-0 items-center gap-1 border-b border-border pr-2 pl-4">
            <QuickAskTitle threadRef={historyOpen ? null : threadRef} />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={gt`New quick ask`}
              title={gt`New quick ask`}
              onClick={startNew}
            >
              <SquarePenIcon />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Quick ask history`}
              title={gt`Quick ask history`}
              aria-pressed={historyOpen}
              onClick={() => setHistoryOpen((open) => !open)}
            >
              <HistoryIcon />
            </Button>
            {inDesktopWindow ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Hide quick ask`}
                title={gt`Hide quick ask`}
                onClick={hide}
              >
                <XIcon />
              </Button>
            ) : null}
          </header>
        ) : null}
        {environmentId === null ? (
          <p className="drag-region px-5 py-4 text-sm text-muted-foreground" role="status">
            {primaryEnvironmentId !== null && scratchWorkspaceRootFor(primaryEnvironmentId) === null
              ? gt`Quick asks need a connected environment that can start threads without a project.`
              : gt`Connecting…`}
          </p>
        ) : historyOpen ? (
          <QuickAskHistory
            environmentId={environmentId}
            activeThreadId={threadId}
            onOpen={(opened) => {
              setThreadId(opened);
              setHistoryOpen(false);
            }}
            onDeleted={(deleted) => {
              if (deleted === threadId) setThreadId(null);
            }}
          />
        ) : threadRef !== null ? (
          <QuickAskConversation
            key={threadRef.threadId}
            threadRef={threadRef}
            transparent={glass}
          />
        ) : (
          <QuickAskPill
            environmentId={environmentId}
            draft={draft}
            inputRef={pillInputRef}
            picked={pickedModel}
            onPick={setPickedModel}
            onPickerOpenChange={setPickerOpen}
            onShowHistory={() => setHistoryOpen(true)}
            onStarted={setThreadId}
          />
        )}
      </div>
    </div>
  );
}

function QuickAskTitle({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const shell = useQuietThreadShell(threadRef);
  return (
    <h1 className="min-w-0 flex-1 truncate text-sm font-medium">
      {threadRef === null ? gt`Quick asks` : (shell?.title ?? gt`Quick ask`)}
    </h1>
  );
}

function QuickAskPill({
  environmentId,
  draft,
  inputRef,
  picked,
  onPick,
  onPickerOpenChange,
  onShowHistory,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly draft: QuickAskDraft;
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly picked: ModelSelection | null;
  readonly onPick: (selection: ModelSelection) => void;
  readonly onPickerOpenChange: (open: boolean) => void;
  readonly onShowHistory: () => void;
  readonly onStarted: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { openScratchProject } = useScratchProject();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const { text, attachments, sending, setSending, error, setError } = draft;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const connection = Option.getOrNull(usePreparedConnection(environmentId));
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const modelSelection =
    picked !== null &&
    instanceEntries.some((entry) => entry.instanceId === picked.instanceId && entry.enabled)
      ? picked
      : scheduledTaskDefaultModel(settings, null, instanceEntries);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    modelSelection?.instanceId,
    modelSelection?.model,
  );

  const addFiles = (files: ReadonlyArray<File>) =>
    void draft.addFiles({
      environmentId,
      files,
      maxFileBytes: fileAttachmentStagingLimit({
        attachmentUploadsCapabilityKnown: serverConfig !== null,
        supportsAttachmentUploads: serverConfig !== null,
        maxFileAttachmentBytes: environmentFileAttachmentBytes(serverConfig, connection),
      }),
    });
  const dropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive,
    addFiles,
    addFolders: () => setError(gt`Folders can’t be attached to a quick ask.`),
  });

  const canSend =
    !sending &&
    !draft.preparing &&
    modelSelection !== null &&
    (text.trim().length > 0 || attachments.length > 0);
  const send = async () => {
    if (!canSend || modelSelection === null) return;
    setSending(true);
    setError(null);
    const project = await openScratchProject(environmentId, gt`Could not start a quick ask`);
    if (project === null) {
      setSending(false);
      return;
    }
    const uploaded = await draft.uploadAttachments(environmentId);
    if (uploaded === null) {
      setSending(false);
      setError(m(msg("Retry or remove failed uploads before sending.")));
      return;
    }
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();
    const title = deriveThreadTitleSeed({ text, attachments: uploaded }, m);
    const turn = await startThreadTurn({
      environmentId,
      input: {
        threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: uploaded },
        modelSelection,
        titleSeed: title,
        runtimeMode: settings.defaultRuntimeMode,
        interactionMode: "default",
        createdAt,
        bootstrap: {
          createThread: {
            projectId: project.id,
            title,
            modelSelection,
            runtimeMode: settings.defaultRuntimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
            quickAsk: true,
          },
        },
      },
    });
    setSending(false);
    if (turn._tag === "Failure") {
      if (!isAtomCommandInterrupted(turn)) {
        setError(
          thrownErrorMessage(squashAtomCommandFailure(turn), m) ?? gt`Could not send the question.`,
        );
      }
      return;
    }
    draft.clear();
    onStarted(threadId);
  };

  return (
    <div
      className={cn(
        "drag-region flex flex-col gap-2 rounded-[inherit] px-3 py-2.5",
        dragActive && "bg-primary/10 ring-2 ring-primary/60 ring-inset",
      )}
      {...dropHandlers}
    >
      {attachments.length > 0 ? (
        <QuickAskAttachments
          attachments={attachments}
          disabled={sending}
          onRemove={draft.removeAttachment}
        />
      ) : null}
      <div className="flex items-end gap-1.5">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            addFiles([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Attach files`}
          title={gt`Attach files`}
          disabled={sending}
          onClick={() => fileInputRef.current?.click()}
        >
          <PaperclipIcon />
        </Button>
        <textarea
          ref={inputRef}
          autoFocus
          rows={1}
          value={text}
          placeholder={gt`Ask anything`}
          aria-label={gt`Question`}
          className="max-h-40 min-h-8 flex-1 resize-none self-center bg-transparent py-1 text-sm leading-6 outline-none [field-sizing:content] placeholder:text-muted-foreground"
          onChange={(event) => draft.setText(event.target.value)}
          onPaste={(event) => {
            const files = [...event.clipboardData.files];
            const handled = shouldHandleComposerAttachmentPaste({
              files,
              plainText: event.clipboardData.getData("text/plain"),
              htmlIsOnlyImage:
                clipboardHtmlImageContent(event.clipboardData.getData("text/html")) ===
                "only-image",
            });
            if (!handled) return;
            event.preventDefault();
            addFiles(files);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
        />
        {modelSelection !== null ? (
          <ProviderModelPicker
            environmentId={environmentId}
            activeInstanceId={modelSelection.instanceId}
            model={modelSelection.model}
            lockedProvider={null}
            instanceEntries={instanceEntries}
            modelOptionsByInstance={modelOptionsByInstance}
            isComposerOwned={false}
            compact
            popupAlign="end"
            disabled={sending}
            onOpenChange={onPickerOpenChange}
            onInstanceModelChange={(instanceId, model) =>
              onPick(createModelSelection(instanceId, model))
            }
          />
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Quick ask history`}
          title={gt`Quick ask history`}
          onClick={onShowHistory}
        >
          <HistoryIcon />
        </Button>
        <Button
          type="button"
          size="icon-sm-pill"
          aria-label={gt`Send`}
          disabled={!canSend}
          onClick={() => void send()}
        >
          <ArrowUpIcon />
        </Button>
      </div>
      {modelSelection === null ? (
        <p className="px-2 pb-1 text-xs text-muted-foreground" role="status">
          {gt`No model is ready to use. Set one up in Settings.`}
        </p>
      ) : null}
      {error !== null ? (
        <p className="px-2 pb-1 text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function QuickAskConversation({
  threadRef,
  transparent,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly transparent: boolean;
}) {
  const gt = useGT();
  const shell = useQuietThreadShell(threadRef);
  const snapshotLoaded = useEnvironmentShellHasSnapshot(threadRef.environmentId);
  // The window has no diff panel or terminal drawer for an embedded thread to borrow.
  const panel: SideChatParentPanel = {
    hostRef: threadRef,
    transparent,
    openToolDiff: () => {},
    runShellCommand: () => {},
  };
  return shell === null ? (
    <p className="p-4 text-sm text-muted-foreground" role="status">
      {snapshotLoaded ? gt`Starting…` : gt`Loading…`}
    </p>
  ) : (
    // The attribute is how the embedded chat knows the keyboard is meant for it.
    <div data-side-chat-pane className="flex min-h-0 flex-1 flex-col">
      <BackgroundThreadContext value>
        <ComposerHandleContext value={null}>
          <ChatView
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
            routeKind="server"
            embedded={panel}
          />
        </ComposerHandleContext>
      </BackgroundThreadContext>
    </div>
  );
}

function QuickAskHistory({
  environmentId,
  activeThreadId,
  onOpen,
  onDeleted,
}: {
  readonly environmentId: EnvironmentId;
  readonly activeThreadId: ThreadId | null;
  readonly onOpen: (threadId: ThreadId) => void;
  readonly onDeleted: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const deleteThread = useAtomCommand(threadEnvironment.delete);
  const needle = query.trim().toLowerCase();
  const asks = useQuietThreadShells()
    .filter(
      (shell) =>
        shell.environmentId === environmentId &&
        shell.lineage.quickAsk === true &&
        shell.archivedAt === null &&
        shell.title.toLowerCase().includes(needle),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <input
        autoFocus
        value={query}
        placeholder={gt`Search quick asks`}
        aria-label={gt`Search quick asks`}
        className="h-10 shrink-0 border-b border-border bg-transparent px-4 text-sm outline-none placeholder:text-muted-foreground"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          const first = asks[0];
          if (event.key === "Enter" && first) onOpen(first.id);
        }}
      />
      {asks.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground" role="status">
          {needle.length > 0 ? gt`No quick asks match.` : gt`No quick asks yet.`}
        </p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {asks.map((ask) => (
            <li
              key={ask.id}
              className={cn(
                "group flex items-center rounded-lg hover:bg-accent",
                ask.id === activeThreadId && "bg-accent",
              )}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-baseline gap-3 px-2.5 py-2 text-left text-sm outline-none focus-visible:underline"
                onClick={() => onOpen(ask.id)}
              >
                <span className="min-w-0 flex-1 truncate">{ask.title}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatRelativeTimeLabel(ask.updatedAt)}
                </span>
              </button>
              <button
                type="button"
                aria-label={gt`Delete ${{ title: ask.title }}`}
                className="mr-1.5 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-destructive focus-visible:opacity-100"
                onClick={() => {
                  onDeleted(ask.id);
                  void deleteThread({ environmentId, input: { threadId: ask.id } });
                }}
              >
                <Trash2Icon className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
