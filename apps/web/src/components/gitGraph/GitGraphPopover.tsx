import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { NAVIGATION_ENTRY_LABELS } from "@t3tools/client-runtime/navigation-entries";
import type { EnvironmentId, VcsStatusResult } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { GitGraphIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { cn } from "~/lib/utils";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { vcsEnvironment } from "~/state/vcs";
import { buildThreadRouteParams } from "~/threadRoutes";

import { resolveThreadStatusPill } from "../Sidebar.logic";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";
import {
  collectGitGraphBranches,
  GIT_GRAPH_STAGES,
  gitGraphBranchNeedsStatus,
  gitGraphStatusKey,
  groupGitGraphLanes,
  resolveGitGraphLane,
  type GitGraphLane,
  type GitGraphRow,
  type GitGraphStage,
  type GitGraphTargetGroup,
  type GitGraphBranch,
} from "./GitGraph.logic";

const LANE_COLORS = [
  {
    fill: "bg-blue-500",
    line: "border-blue-500",
    chip: "border-blue-500/50 bg-blue-500/15",
    halo: "ring-blue-500/30",
  },
  {
    fill: "bg-teal-500",
    line: "border-teal-500",
    chip: "border-teal-500/50 bg-teal-500/15",
    halo: "ring-teal-500/30",
  },
  {
    fill: "bg-violet-500",
    line: "border-violet-500",
    chip: "border-violet-500/50 bg-violet-500/15",
    halo: "ring-violet-500/30",
  },
  {
    fill: "bg-amber-500",
    line: "border-amber-500",
    chip: "border-amber-500/50 bg-amber-500/15",
    halo: "ring-amber-500/30",
  },
  {
    fill: "bg-rose-500",
    line: "border-rose-500",
    chip: "border-rose-500/50 bg-rose-500/15",
    halo: "ring-rose-500/30",
  },
  {
    fill: "bg-cyan-500",
    line: "border-cyan-500",
    chip: "border-cyan-500/50 bg-cyan-500/15",
    halo: "ring-cyan-500/30",
  },
] as const;

const laneColor = (index: number) => LANE_COLORS[index % LANE_COLORS.length]!;

// Rails sit on an 18px grid, one column per level of stacking.
const RAIL_LEFT = 19;
const RAIL_STEP = 18;

const STAGE_LABELS = {
  edits: msg({ context: "git graph stage: changes not committed yet" })`Edits`,
  committed: msg({ context: "git graph stage" })`Committed`,
  pushed: msg({ context: "git graph stage" })`Pushed`,
  pullRequest: msg("Pull request"),
  merged: msg({ context: "pull request state" })`Merged`,
} satisfies Record<GitGraphStage, unknown>;

const PULL_REQUEST_STATUS = {
  merged: {
    label: msg({ context: "pull request state" })`Merged`,
    tone: "text-muted-foreground",
  },
  closed: {
    label: msg({ context: "pull request state" })`Closed`,
    tone: "text-muted-foreground",
  },
  draft: { label: msg({ context: "pull request state" })`Draft`, tone: "text-muted-foreground" },
  failing: { label: msg("Checks failing"), tone: "text-destructive" },
  pending: { label: msg("Checks running"), tone: "text-info-foreground" },
  approved: {
    label: msg({ context: "pull request review state" })`Approved`,
    tone: "text-success-foreground",
  },
  "changes-requested": { label: msg("Changes requested"), tone: "text-warning-foreground" },
  open: { label: msg({ context: "pull request state" })`Open`, tone: "text-muted-foreground" },
} as const;

/** A missing entry is still loading; null could not be read. */
const gitGraphStatusesAtom = Atom.family((targetsKey: string) => {
  const targets = JSON.parse(targetsKey) as ReadonlyArray<readonly [EnvironmentId, string]>;
  return Atom.make((get) => {
    const statuses = new Map<string, VcsStatusResult | null>();
    for (const [environmentId, cwd] of targets) {
      const result = get(vcsEnvironment.status({ environmentId, input: { cwd } }));
      if (AsyncResult.isSuccess(result)) {
        statuses.set(gitGraphStatusKey(environmentId, cwd), result.value);
      } else if (AsyncResult.isFailure(result)) {
        statuses.set(gitGraphStatusKey(environmentId, cwd), null);
      }
    }
    return statuses;
  }).pipe(Atom.withLabel(`web-git-graph-statuses:${targetsKey}`));
});

function StagePips({
  stage,
  color,
  label,
}: {
  stage: GitGraphStage;
  color: (typeof LANE_COLORS)[number];
  label: string;
}) {
  const reached = GIT_GRAPH_STAGES.indexOf(stage);
  return (
    <span role="img" aria-label={label} className="ml-auto flex shrink-0 items-center">
      {GIT_GRAPH_STAGES.map((name, index) => (
        <Fragment key={name}>
          {index > 0 ? (
            <span
              className={cn("h-px w-2", index <= reached ? color.fill : "bg-muted-foreground/40")}
            />
          ) : null}
          <span
            className={cn(
              "size-[7px] rounded-full border",
              index <= reached ? [color.fill, color.line] : "border-muted-foreground/40",
              index === reached && stage !== "merged" && ["ring-2", color.halo],
            )}
          />
        </Fragment>
      ))}
    </span>
  );
}

function LaneRow({ row, onOpen }: { row: GitGraphRow; onOpen: (lane: GitGraphLane) => void }) {
  const gt = useGT();
  const m = useMessages();
  const { lane } = row;
  const { thread } = lane.branch;
  const color = laneColor(row.color);
  const left = RAIL_LEFT + row.depth * RAIL_STEP;
  const agent = resolveThreadStatusPill({ thread });
  const pullRequest =
    lane.pullRequestStatus === null ? null : PULL_REQUEST_STATUS[lane.pullRequestStatus];
  const stageLabel = m(STAGE_LABELS[lane.stage]);

  let detail: string | null = null;
  if (lane.detail.kind === "pullRequest") {
    detail = `#${lane.detail.number}`;
  } else if (lane.detail.kind === "files") {
    const { count } = lane.detail;
    detail =
      count === 0
        ? gt`Uncommitted changes`
        : gt`${plural(
            { count },
            {
              one: part`${{ count }} file changed`,
              other: part`${{ count }} files changed`,
            },
          )}`;
  } else if (lane.detail.kind === "unpushed") {
    const { count } = lane.detail;
    detail = gt`${plural(
      { count },
      {
        one: part`${{ count }} commit to push`,
        other: part`${{ count }} commits to push`,
      },
    )}`;
  } else if (lane.detail.kind === "pushed") {
    detail = gt`Pushed, no pull request`;
  } else if (!lane.loading) {
    detail = gt`No changes yet`;
  }

  return (
    <button
      type="button"
      className={cn(
        "relative block w-full py-1.5 pr-3 text-left outline-none hover:bg-accent focus-visible:bg-accent",
        lane.stage === "merged" && "opacity-60",
      )}
      style={{ paddingLeft: left + 33 }}
      onClick={() => onOpen(lane)}
    >
      {row.passThrough.map((passing, level) =>
        passing === null ? null : (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- a rail's level is its identity
            key={level}
            aria-hidden
            className={cn("absolute inset-y-0 w-0.5", laneColor(passing).fill)}
            style={{ left: RAIL_LEFT + level * RAIL_STEP }}
          />
        ),
      )}
      <span
        aria-hidden
        className={cn(
          "absolute top-0 w-0.5",
          color.fill,
          row.last ? "h-[calc(50%-13px)]" : "bottom-0",
        )}
        style={{ left }}
      />
      <span
        aria-hidden
        className={cn(
          "absolute top-[calc(50%-13px)] h-3.5 w-[15px] rounded-bl-lg border-b-2 border-l-2",
          color.line,
        )}
        style={{ left }}
      />
      {row.childColor === null ? null : (
        <span
          aria-hidden
          className={cn("absolute top-1/2 bottom-0 w-0.5", laneColor(row.childColor).fill)}
          style={{ left: left + RAIL_STEP }}
        />
      )}
      <span
        aria-hidden
        className={cn("absolute top-1/2 size-2.5 -translate-y-1/2 rounded-full", color.fill)}
        style={{ left: left + 14 }}
      />
      <span className="flex items-center gap-2">
        {agent === null ? null : (
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", agent.dotClass)} />
        )}
        <span className="min-w-0 truncate text-sm font-medium">{thread.title}</span>
        {pullRequest !== null ? (
          <span className={cn("ml-auto shrink-0 text-2xs", pullRequest.tone)}>
            {m(pullRequest.label)}
          </span>
        ) : agent !== null ? (
          <span className={cn("ml-auto shrink-0 text-2xs", agent.colorClass)}>
            {m(agent.label)}
          </span>
        ) : null}
      </span>
      <span className="mt-0.5 flex items-center gap-2 text-2xs text-muted-foreground">
        {thread.branch === null ? null : (
          <span className="min-w-0 truncate font-mono">{thread.branch}</span>
        )}
        {detail === null ? null : <span className="shrink-0">{detail}</span>}
        <StagePips stage={lane.stage} color={color} label={gt`Stage: ${{ stageLabel }}`} />
      </span>
    </button>
  );
}

function TargetGroup({
  group,
  onOpen,
}: {
  group: GitGraphTargetGroup;
  onOpen: (lane: GitGraphLane) => void;
}) {
  const gt = useGT();
  const color = laneColor(group.color);
  const count = group.rows.filter((row) => row.depth === 0).length;
  return (
    <div>
      <div className="relative flex h-7 items-center gap-2 pr-3 pl-8.5">
        <span
          aria-hidden
          className={cn("absolute top-1/2 bottom-0 left-[19px] w-0.5", color.fill)}
        />
        <span
          aria-hidden
          className={cn(
            "absolute top-1/2 left-[15px] size-2.5 -translate-y-1/2 rounded-full",
            color.fill,
          )}
        />
        {group.target === null ? (
          <span className="text-xs text-muted-foreground">
            {group.loading ? gt`Checking branches…` : gt`No base branch`}
          </span>
        ) : (
          <>
            <span
              className={cn(
                "min-w-0 truncate rounded-md border px-1.5 font-mono text-2xs leading-4",
                color.chip,
              )}
            >
              {group.target}
            </span>
            <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
              {gt`${{ count }} landing here`}
            </span>
          </>
        )}
      </div>
      {group.rows.map((row) => (
        <LaneRow key={row.lane.branch.key} row={row} onOpen={onOpen} />
      ))}
    </div>
  );
}

function GitGraphLanes({
  branches,
  statusTargetsKey,
  onOpenThread,
}: {
  branches: ReadonlyArray<GitGraphBranch>;
  statusTargetsKey: string;
  onOpenThread: () => void;
}) {
  const statuses = useAtomValue(gitGraphStatusesAtom(statusTargetsKey));
  const projects = useProjects();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const gt = useGT();

  const graph = groupGitGraphLanes(
    branches.flatMap((branch) => {
      const lane = resolveGitGraphLane(
        branch,
        gitGraphBranchNeedsStatus(branch)
          ? statuses.get(gitGraphStatusKey(branch.environmentId, branch.checkoutPath))
          : null,
      );
      return lane === null ? [] : [lane];
    }),
  )
    .map((project) => ({
      ...project,
      title:
        projects.find(
          (candidate) =>
            candidate.environmentId === project.environmentId && candidate.id === project.projectId,
        )?.title ?? null,
    }))
    .toSorted((a, b) => (a.title ?? "").localeCompare(b.title ?? ""));

  const openLane = (lane: GitGraphLane) => {
    const { thread } = lane.branch;
    onOpenThread();
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });
  };

  if (graph.length === 0) {
    return (
      <p className="px-3 py-4 text-xs text-muted-foreground">
        <T>Nothing in flight. Threads working on a branch or in a worktree show up here.</T>
      </p>
    );
  }
  return graph.map((project) => {
    const count = project.branchCount;
    return (
      <section key={project.key} className="border-b border-border/60 pb-1.5 last:border-b-0">
        <div className="flex items-center gap-2 px-3 pt-2.5 pb-1">
          <span className="min-w-0 truncate text-sm font-semibold">{project.title}</span>
          <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
            {gt`${plural(
              { count },
              {
                one: part`${{ count }} branch`,
                other: part`${{ count }} branches`,
              },
            )}`}
          </span>
        </div>
        <div className="flex flex-col gap-1">
          {project.groups.map((group) => (
            <TargetGroup key={group.key} group={group} onOpen={openLane} />
          ))}
        </div>
      </section>
    );
  });
}

function GitGraph({ onOpenThread }: { onOpenThread: () => void }) {
  const threads = useQuietThreadShells();
  const projects = useProjects();
  const workspaceRoots = new Map(
    projects.flatMap((project) =>
      project.isScratch === true
        ? []
        : [[`${project.environmentId}:${project.id}`, project.workspaceRoot] as const],
    ),
  );
  const branches = collectGitGraphBranches(threads, workspaceRoots);
  const statusTargetsKey = JSON.stringify(
    [
      ...new Map(
        branches
          .filter(gitGraphBranchNeedsStatus)
          .map((branch) => [
            gitGraphStatusKey(branch.environmentId, branch.checkoutPath),
            [branch.environmentId, branch.checkoutPath] as const,
          ]),
      ).values(),
    ].toSorted(([, a], [, b]) => a.localeCompare(b)),
  );
  return (
    <>
      <GitGraphLanes
        branches={branches}
        statusTargetsKey={statusTargetsKey}
        onOpenThread={onOpenThread}
      />
      <p className="border-t border-border/60 px-3 py-2 text-2xs text-muted-foreground">
        <T>
          Stages: edits, committed, pushed, pull request, merged. Click a row to open its thread.
        </T>
      </p>
    </>
  );
}

export function GitGraphMenuItem() {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const label = m(NAVIGATION_ENTRY_LABELS.gitGraph);
  return (
    <SidebarMenuItem className="shrink-0">
      <Popover open={open} onOpenChange={setOpen}>
        <SharedTooltipTrigger
          render={<PopoverTrigger render={<SidebarMenuButton aria-label={label} size="icon" />} />}
          label={label}
          disabled={open}
        >
          <GitGraphIcon />
        </SharedTooltipTrigger>
        <PopoverPopup side="top" align="start" padding="none" width="lg">
          <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2.5">
            <GitGraphIcon aria-hidden className="size-4" />
            <PopoverTitle>{label}</PopoverTitle>
          </div>
          <GitGraph onOpenThread={() => setOpen(false)} />
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}
