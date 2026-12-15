import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  FORK_BRANCH,
  FORK_REPOSITORY,
  UPSTREAM_BRANCH,
  UPSTREAM_REPOSITORY,
} from "@t3tools/shared/fork";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ArrowDownToLineIcon, GitForkIcon, RotateCwIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { APP_BASE_NAME } from "~/branding";
import { cn, newMessageId, newThreadId } from "~/lib/utils";
import { ensureLocalApi } from "~/localApi";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import {
  forkCommitsSinceBuildAtom,
  upstreamCommitsAheadAtom,
  useCommitsAhead,
  useForkUpdateState,
} from "~/state/forkUpdate";
import { primaryServerProvidersAtom, primaryServerSettingsAtom } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { scheduledTaskDefaultModel } from "../settings/scheduledTasksSettings.logic";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { stackedThreadToast } from "../ui/toastHelpers";

interface SidebarForkItem {
  readonly icon: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
}

const DOT_STYLES = {
  attention: "bg-warning",
  ready: "bg-success",
  failed: "bg-destructive",
} as const;

function dotted(icon: ReactNode, tone: keyof typeof DOT_STYLES | null) {
  return (
    <span className="relative inline-flex">
      {icon}
      {tone === null ? null : (
        <span
          aria-hidden
          className={cn(
            "absolute -top-1 -right-1.5 size-2 rounded-full ring-2 ring-sidebar",
            DOT_STYLES[tone],
          )}
        />
      )}
    </span>
  );
}

/**
 * The desktop app's own update button: it builds the fork's branch on this machine, then offers a
 * restart into the new build. Null where the app cannot replace itself.
 */
export function useSidebarForkUpdateItem(): SidebarForkItem | null {
  const gt = useGT();
  const state = useForkUpdateState();
  const commitsAtom = forkCommitsSinceBuildAtom(state?.commit ?? null);
  const behind = useCommitsAhead(commitsAtom);
  const recheck = useAtomRefresh(commitsAtom);
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.forkUpdate;
  if (state === null || !state.supported || bridge === undefined) return null;
  const app = APP_BASE_NAME;

  if (state.status === "building") {
    return {
      icon: <Spinner size="sm" />,
      label:
        state.step === "install"
          ? gt`Installing what the ${{ app }} update needs`
          : state.step === "build"
            ? gt`Building the ${{ app }} update`
            : gt`Downloading the ${{ app }} update`,
      onClick: () => {},
    };
  }
  if (state.status === "ready") {
    return {
      icon: dotted(<RotateCwIcon className="size-4" />, "ready"),
      label: gt`Restart to update ${{ app }}`,
      onClick: () => {
        void ensureLocalApi()
          .dialogs.confirm(
            gt`Restart ${{ app }} to finish updating? Running threads are interrupted.`,
            { initialFocus: "confirm" },
          )
          .then((confirmed) => (confirmed ? bridge.install() : undefined))
          .catch(() => undefined);
      },
    };
  }
  if (state.status === "failed") {
    return {
      icon: dotted(<ArrowDownToLineIcon className="size-4" />, "failed"),
      label: gt`${{ app }} update failed. Click to try again. ${{ reason: state.message ?? "" }}`,
      onClick: () => void bridge.build(),
    };
  }
  if (behind !== null && behind > 0) {
    return {
      icon: dotted(<ArrowDownToLineIcon className="size-4" />, "attention"),
      label: gt`Update ${{ app }}. New commits: ${{ count: behind }}`,
      onClick: () => void bridge.build(),
    };
  }
  return {
    icon: <ArrowDownToLineIcon className="size-4" />,
    label: behind === null ? gt`Check for ${{ app }} updates` : gt`${{ app }} is up to date`,
    onClick: recheck,
  };
}

const forkRepositoryKey = `github.com/${FORK_REPOSITORY}`.toLowerCase();

const SYNC_TITLE = "Merge the latest T3 Code";

// The brief for the agent that does the merge. It is sent as written, so it is not translated.
const SYNC_BRIEF = `Bring the latest ${UPSTREAM_REPOSITORY} into this fork.

This repository is a fork of ${UPSTREAM_REPOSITORY}. You are in a fresh worktree based on origin/${FORK_BRANCH}.

1. Make sure a remote for https://github.com/${UPSTREAM_REPOSITORY}.git exists (add it as \`upstream\` if it does not) and fetch its \`${UPSTREAM_BRANCH}\` branch.
2. Merge it into this branch with a merge commit. Do not rebase, and never force-push.
3. Resolve every conflict. Keep the fork's own behaviour and identity (its app name, app id, data folders and fork-only features) and take upstream's changes everywhere else. Where upstream rewrote code a fork feature depends on, port the feature onto the new code rather than dropping either side.
4. Run \`vp i\`, then \`vp run check:changed\`, and fix what the merge broke.
5. If the checks pass, push the result to \`${FORK_BRANCH}\` on origin with a normal push. If you could not resolve something safely, or checks still fail, push this branch instead, leave \`${FORK_BRANCH}\` alone, and say exactly what is left.

Finish with a short summary: how many upstream commits came in, which conflicts you resolved and how, and the check results.`;

/**
 * Starts an agent thread that merges the upstream project into the fork. Null unless the primary
 * environment has the fork's repository as a project.
 */
export function useSidebarUpstreamSyncItem(): SidebarForkItem | null {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const project = useProjects().find(
    (candidate) =>
      candidate.environmentId === environmentId &&
      candidate.repositoryIdentity?.canonicalKey.toLowerCase() === forkRepositoryKey,
  );
  const settings = useAtomValue(primaryServerSettingsAtom);
  const providers = useAtomValue(primaryServerProvidersAtom);
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const ahead = useCommitsAhead(upstreamCommitsAheadAtom);
  const recheck = useAtomRefresh(upstreamCommitsAheadAtom);
  const [starting, setStarting] = useState(false);
  if (environmentId === null || project === undefined) return null;

  const icon = <GitForkIcon className="size-4" />;
  if (starting) {
    return { icon: <Spinner size="sm" />, label: gt`Starting the merge task`, onClick: () => {} };
  }
  if (ahead === null || ahead === 0) {
    return {
      icon,
      label: ahead === null ? gt`Check for new T3 Code commits` : gt`Up to date with T3 Code`,
      onClick: recheck,
    };
  }

  const start = async () => {
    const modelSelection = scheduledTaskDefaultModel(
      settings,
      project,
      providerInstanceEntriesFor(providers, settings, project.id),
    );
    if (modelSelection === null) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not start the merge task`,
          description: gt`No agent is ready. Set one up in Settings first.`,
        }),
      );
      return;
    }
    const confirmed = await ensureLocalApi()
      .dialogs.confirm(
        gt`Start a task that merges the latest T3 Code into this fork? It works in its own worktree.`,
        { initialFocus: "confirm" },
      )
      .catch(() => false);
    if (!confirmed) return;
    setStarting(true);
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();
    const turn = await startThreadTurn({
      environmentId,
      input: {
        threadId,
        message: { messageId: newMessageId(), role: "user", text: SYNC_BRIEF, attachments: [] },
        modelSelection,
        runtimeMode: settings.defaultRuntimeMode,
        interactionMode: "default",
        createdAt,
        bootstrap: {
          createThread: {
            projectId: project.id,
            title: SYNC_TITLE,
            modelSelection,
            runtimeMode: settings.defaultRuntimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          },
          // The main checkout may hold unfinished work, so the merge gets its own worktree.
          prepareWorktree: {
            projectCwd: project.workspaceRoot,
            baseBranch: FORK_BRANCH,
            startFromOrigin: true,
          },
          runSetupScript: true,
        },
      },
    });
    setStarting(false);
    if (turn._tag === "Failure") {
      if (!isAtomCommandInterrupted(turn)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not start the merge task`,
            description: thrownErrorMessage(squashAtomCommandFailure(turn), m) ?? "",
          }),
        );
      }
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };

  return {
    icon: dotted(icon, "attention"),
    label: gt`Merge T3 Code into this fork. New commits: ${{ count: ahead }}`,
    onClick: () => void start(),
  };
}
