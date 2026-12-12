import { useAtomValue } from "@effect/atom-react";
import type {
  VercelDeployment,
  VercelDeploymentsSnapshot,
  VercelDeploymentState,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { BanIcon, CircleCheckIcon, CircleXIcon, TriangleIcon, XIcon } from "lucide-react";
import { type ReactNode, useSyncExternalStore } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { primaryServerSettingsAtom } from "~/state/server";
import { vercelEnvironment } from "~/state/vercel";
import { formatRelativeElapsed } from "~/timestampFormat";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";

const DismissedDeployments = Schema.Array(Schema.String);
const NONE_DISMISSED: typeof DismissedDeployments.Type = [];

/** A pill comes back when its deployment changes state, so a dismissed build still reports how it ended. */
const dismissKey = (deployment: VercelDeployment) => `${deployment.id}:${deployment.state}`;

function useDismissedDeployments() {
  return useLocalStorage("t3code.vercelDismissedDeployments", NONE_DISMISSED, DismissedDeployments);
}

function useVercelDeployments(): VercelDeploymentsSnapshot | null {
  const environmentId = usePrimaryEnvironmentId();
  const configured = useAtomValue(
    primaryServerSettingsAtom,
    ({ vercel }) => vercel.token !== "" && vercel.projects.length > 0,
  );
  return useEnvironmentQuery(
    environmentId !== null && configured
      ? vercelEnvironment.deployments({ environmentId, input: {} })
      : null,
  ).data;
}

function useNow(intervalMs: number): number {
  const subscribe = (onChange: () => void) => {
    const timer = setInterval(onChange, intervalMs);
    return () => clearInterval(timer);
  };
  return useSyncExternalStore(subscribe, () => Math.floor(Date.now() / intervalMs) * intervalMs);
}

function formatBuildClock(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const PILL_STYLES: Record<VercelDeploymentState, string> = {
  building: "bg-sidebar-control-surface text-sidebar-foreground",
  ready: "bg-sidebar-control-surface text-sidebar-foreground",
  canceled: "bg-sidebar-control-surface text-sidebar-foreground",
  failed: "bg-destructive/12 text-destructive",
};

function VercelPill({
  name,
  deployment,
  onDismiss,
}: {
  readonly name: string;
  readonly deployment: VercelDeployment;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const building = deployment.state === "building";
  const now = useNow(building ? 1_000 : 60_000);
  const elapsedMs = Math.max(0, now - deployment.createdAt);
  const status =
    deployment.state === "building"
      ? gt({ context: "Vercel deployment state" })`Building`
      : deployment.state === "ready"
        ? gt({ context: "Vercel deployment state" })`Ready`
        : deployment.state === "failed"
          ? gt({ context: "Vercel deployment state" })`Build failed`
          : gt({ context: "Vercel deployment state" })`Canceled`;
  const label =
    deployment.branch === null
      ? gt`Open on Vercel`
      : gt`Open the ${{ branch: deployment.branch }} deployment on Vercel`;
  const content = (
    <>
      {deployment.state === "building" ? (
        <Spinner size="sm" className="shrink-0" />
      ) : deployment.state === "ready" ? (
        <CircleCheckIcon className="size-3.5 shrink-0 text-success" />
      ) : deployment.state === "failed" ? (
        <CircleXIcon className="size-3.5 shrink-0" />
      ) : (
        <BanIcon className="size-3.5 shrink-0 opacity-70" />
      )}
      <span className="flex min-w-0 flex-1">
        <span className="truncate font-semibold">{name}</span>
        <span className="shrink-0 whitespace-pre"> · {status}</span>
      </span>
      <span className="shrink-0 font-mono tabular-nums opacity-70 group-focus-within/vercel:hidden group-hover/vercel:hidden pointer-coarse:hidden">
        {building ? formatBuildClock(elapsedMs) : formatRelativeElapsed(elapsedMs, m).value}
      </span>
    </>
  );
  const contentClassName = "flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left";

  return (
    <div
      className={cn(
        "group/vercel relative mx-(--sidebar-row-content-inset) flex min-h-7 shrink-0 items-center overflow-hidden rounded-lg text-2xs leading-4 font-medium",
        PILL_STYLES[deployment.state],
      )}
    >
      {deployment.url === null ? (
        <div className={contentClassName}>{content}</div>
      ) : (
        <SharedTooltipTrigger
          render={
            <a
              href={deployment.url}
              target="_blank"
              rel="noreferrer"
              aria-label={label}
              className={cn(
                contentClassName,
                "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              )}
            >
              {content}
            </a>
          }
          label={label}
          side="right"
        />
      )}
      <button
        type="button"
        aria-label={gt`Dismiss`}
        className="mr-1 hidden size-5 shrink-0 cursor-pointer items-center justify-center rounded-md opacity-70 outline-none group-focus-within/vercel:flex group-hover/vercel:flex hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:flex"
        onClick={onDismiss}
      >
        <XIcon className="size-3.5 shrink-0" />
      </button>
    </div>
  );
}

/** One pill per pinned project whose newest deployment has not been dismissed. */
export function SidebarVercelPills() {
  const snapshot = useVercelDeployments();
  const [dismissed, setDismissed] = useDismissedDeployments();
  if (snapshot === null) return null;
  const current = snapshot.projects.flatMap(({ deployment }) =>
    deployment === null ? [] : [dismissKey(deployment)],
  );

  return snapshot.projects.map(({ projectId, name, deployment }) => {
    if (deployment === null) return null;
    const key = dismissKey(deployment);
    if (dismissed.includes(key)) return null;
    return (
      <VercelPill
        key={projectId}
        name={name}
        deployment={deployment}
        // Keys of deployments that are no longer the newest are dropped here, so the list stays short.
        onDismiss={() =>
          setDismissed((previous) => [...previous.filter((k) => current.includes(k)), key])
        }
      />
    );
  });
}

const DOT_STYLES = {
  failed: "bg-destructive",
  building: "bg-warning",
  ready: "bg-success",
  quiet: "bg-muted-foreground",
} as const;

/**
 * The sidebar's Vercel entry: a dot for the worst state across pinned projects. Clicking it hides
 * every pill, or brings back the ones that were dismissed.
 */
export function useSidebarVercelIndicator(): {
  readonly icon: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
} | null {
  const gt = useGT();
  const navigate = useNavigate();
  const snapshot = useVercelDeployments();
  const [dismissed, setDismissed] = useDismissedDeployments();
  if (snapshot === null || snapshot.projects.length === 0) return null;

  const deployments = snapshot.projects.flatMap(({ deployment }) =>
    deployment === null ? [] : [deployment],
  );
  const states = new Set(deployments.map(({ state }) => state));
  const tone = snapshot.tokenRejected
    ? "building"
    : states.has("failed")
      ? "failed"
      : states.has("building")
        ? "building"
        : states.has("ready")
          ? "ready"
          : "quiet";
  const current = deployments.map(dismissKey);
  const anyDismissed = current.some((key) => dismissed.includes(key));

  return {
    icon: (
      <span className="relative inline-flex">
        <TriangleIcon className="size-4 fill-current" />
        <span
          aria-hidden
          className={cn(
            "absolute -top-1 -right-1.5 size-2 rounded-full ring-2 ring-sidebar",
            DOT_STYLES[tone],
          )}
        />
      </span>
    ),
    label: snapshot.tokenRejected
      ? gt`Vercel refused the saved token`
      : anyDismissed
        ? gt`Show Vercel deployments`
        : gt`Hide Vercel deployments`,
    onClick: () => {
      if (snapshot.tokenRejected) return void navigate({ to: "/settings/general" });
      setDismissed(anyDismissed ? [] : current);
    },
  };
}
