import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadCurrentPullRequestLink } from "@t3tools/client-runtime/thread-pull-requests";
import type { EnvironmentId, ProjectId, VcsStatusResult } from "@t3tools/contracts";

export const GIT_GRAPH_STAGES = ["edits", "committed", "pushed", "pullRequest", "merged"] as const;
export type GitGraphStage = (typeof GIT_GRAPH_STAGES)[number];

export type GitGraphPullRequestStatus =
  | "merged"
  | "closed"
  | "draft"
  | "failing"
  | "pending"
  | "approved"
  | "changes-requested"
  | "open";

export type GitGraphDetail =
  | { readonly kind: "none" }
  | { readonly kind: "files"; readonly count: number }
  | { readonly kind: "unpushed"; readonly count: number }
  | { readonly kind: "pushed" }
  | { readonly kind: "pullRequest"; readonly number: number };

export interface GitGraphBranch {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** Where the branch is checked out: the thread's worktree, or the project folder. */
  readonly checkoutPath: string;
  /** In the project folder, which other threads and branches share. */
  readonly local: boolean;
  /** The thread a click opens: the branch's most recent top-level thread. */
  readonly thread: EnvironmentThreadShell;
  readonly pullRequest: ReturnType<typeof resolveThreadCurrentPullRequestLink>;
}

export interface GitGraphLane {
  readonly branch: GitGraphBranch;
  readonly stage: GitGraphStage;
  /** The branch this work merges into; null while unknown. */
  readonly target: string | null;
  readonly loading: boolean;
  readonly detail: GitGraphDetail;
  readonly pullRequestStatus: GitGraphPullRequestStatus | null;
}

export interface GitGraphRow {
  readonly lane: GitGraphLane;
  readonly depth: number;
  readonly last: boolean;
  readonly color: number;
  /** Colour of the rail that drops to this lane's stacked children, if it has any. */
  readonly childColor: number | null;
  /** Per ancestor depth: the colour of a rail that runs through this row, or null. */
  readonly passThrough: ReadonlyArray<number | null>;
}

export interface GitGraphTargetGroup {
  readonly key: string;
  readonly target: string | null;
  readonly loading: boolean;
  readonly color: number;
  readonly rows: ReadonlyArray<GitGraphRow>;
}

export interface GitGraphProject {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly branchCount: number;
  readonly groups: ReadonlyArray<GitGraphTargetGroup>;
}

export function gitGraphStatusKey(environmentId: EnvironmentId, checkoutPath: string): string {
  return `${environmentId}:${checkoutPath}`;
}

const recency = (thread: EnvironmentThreadShell) => thread.latestUserMessageAt ?? thread.createdAt;

/**
 * One entry per branch an unsettled top-level thread works on. `workspaceRoots` holds the folder
 * of each project that can have branches, by `environmentId:projectId`; scratch projects are left out.
 */
export function collectGitGraphBranches(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  workspaceRoots: ReadonlyMap<string, string>,
): ReadonlyArray<GitGraphBranch> {
  const byKey = new Map<string, { checkoutPath: string; sharing: EnvironmentThreadShell[] }>();
  for (const thread of threads) {
    if (
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.settledOverride === "settled" ||
      thread.lineage.relationshipToParent === "subagent" ||
      thread.lineage.sideChat === true ||
      thread.delegatedFrom != null
    ) {
      continue;
    }
    const projectKey = `${thread.environmentId}:${thread.projectId}`;
    const workspaceRoot = workspaceRoots.get(projectKey);
    if (workspaceRoot === undefined) continue;
    // Threads in the project folder share one checkout, so the branch tells them apart.
    const key =
      thread.worktreePath === null
        ? `${projectKey}:${thread.branch ?? thread.id}`
        : gitGraphStatusKey(thread.environmentId, thread.worktreePath);
    const entry = byKey.get(key);
    if (entry) entry.sharing.push(thread);
    else byKey.set(key, { checkoutPath: thread.worktreePath ?? workspaceRoot, sharing: [thread] });
  }
  return [...byKey].map(([key, { checkoutPath, sharing }]) => {
    const ordered = sharing.toSorted((a, b) => recency(b).localeCompare(recency(a)));
    const thread = ordered[0]!;
    let pullRequest: GitGraphBranch["pullRequest"] = null;
    for (const candidate of ordered) {
      pullRequest = resolveThreadCurrentPullRequestLink(candidate.pullRequests);
      if (pullRequest !== null) break;
    }
    return {
      key,
      environmentId: thread.environmentId,
      projectId: thread.projectId,
      checkoutPath,
      local: thread.worktreePath === null,
      thread,
      pullRequest,
    };
  });
}

/** A linked pull request with a snapshot already says its stage and target. */
export function gitGraphBranchNeedsStatus(branch: GitGraphBranch): boolean {
  if (branch.pullRequest?.snapshot != null) return false;
  const phase = branch.thread.connectionPhase;
  return phase === undefined || phase === "connected";
}

/**
 * The server names a base as `main`, `origin/main`, `refs/remotes/origin/main` or, for a local
 * branch with a slash, `refs/heads/team/main`. A short name with a slash is always remote.
 */
function shortBranchName(ref: string): string {
  if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
  const remote = ref.startsWith("refs/remotes/") ? ref.slice("refs/remotes/".length) : ref;
  const slash = remote.indexOf("/");
  return slash === -1 ? remote : remote.slice(slash + 1);
}

/**
 * `status` is the checkout's: undefined while it loads, null when it cannot be read. Returns null
 * for a branch with nothing to show: not a repository, the trunk itself, or a branch in the
 * project folder that is no longer checked out there and has no pull request.
 */
export function resolveGitGraphLane(
  branch: GitGraphBranch,
  checkoutStatus: VcsStatusResult | null | undefined,
): GitGraphLane | null {
  const link = branch.pullRequest;
  const snapshot = link?.snapshot ?? null;
  if (link !== null && snapshot !== null) {
    return {
      branch,
      stage: snapshot.state === "merged" ? "merged" : "pullRequest",
      target: snapshot.baseBranch,
      loading: false,
      detail: { kind: "pullRequest", number: link.number },
      pullRequestStatus:
        snapshot.state !== "open"
          ? snapshot.state
          : snapshot.isDraft
            ? "draft"
            : snapshot.checksState === "failing"
              ? "failing"
              : snapshot.checksState === "pending"
                ? "pending"
                : snapshot.reviewDecision === "approved"
                  ? "approved"
                  : snapshot.reviewDecision === "changes-requested"
                    ? "changes-requested"
                    : "open",
    };
  }

  if (checkoutStatus?.isRepo === false) return null;
  const loading = checkoutStatus === undefined && gitGraphBranchNeedsStatus(branch);
  // The project folder's status describes whichever branch is checked out there now.
  const status =
    checkoutStatus != null &&
    (!branch.local ||
      (branch.thread.branch !== null && checkoutStatus.refName === branch.thread.branch))
      ? checkoutStatus
      : null;
  const base = status?.branchChanges?.baseRef ?? null;
  const assumedTarget = base === null ? null : shortBranchName(base);
  const branchPullRequest = status?.pr?.state === "open" ? status.pr : null;
  if (link !== null || branchPullRequest !== null) {
    return {
      branch,
      stage: "pullRequest",
      target:
        branchPullRequest === null ? assumedTarget : shortBranchName(branchPullRequest.baseRef),
      loading,
      detail: { kind: "pullRequest", number: link?.number ?? branchPullRequest!.number },
      pullRequestStatus: branchPullRequest?.isDraft === true ? "draft" : "open",
    };
  }
  if (status === null) {
    return branch.local
      ? null
      : {
          branch,
          stage: "edits",
          target: null,
          loading,
          detail: { kind: "none" },
          pullRequestStatus: null,
        };
  }
  if (status.isDefaultRef) return null;

  const commits = status.aheadOfDefaultCount ?? status.aheadCount;
  const unpushed = status.hasUpstream ? status.aheadCount : commits;
  const files = status.workingTree.fileCount ?? status.workingTree.files.length;
  const lane = { branch, target: assumedTarget, loading: false, pullRequestStatus: null };
  if (commits === 0 || status.hasWorkingTreeChanges) {
    return {
      ...lane,
      stage: commits === 0 ? "edits" : unpushed > 0 ? "committed" : "pushed",
      detail: status.hasWorkingTreeChanges ? { kind: "files", count: files } : { kind: "none" },
    };
  }
  return unpushed > 0
    ? { ...lane, stage: "committed", detail: { kind: "unpushed", count: unpushed } }
    : { ...lane, stage: "pushed", detail: { kind: "pushed" } };
}

const stageRank = (lane: GitGraphLane) =>
  lane.stage === "merged" ? -1 : GIT_GRAPH_STAGES.indexOf(lane.stage);

const byProgress = (a: GitGraphLane, b: GitGraphLane) =>
  stageRank(b) - stageRank(a) ||
  a.branch.thread.title.localeCompare(b.branch.thread.title) ||
  a.branch.key.localeCompare(b.branch.key);

function groupProjectLanes(lanes: ReadonlyArray<GitGraphLane>): ReadonlyArray<GitGraphTargetGroup> {
  const laneByBranch = new Map<string, GitGraphLane>();
  for (const lane of lanes) {
    const branch = lane.branch.thread.branch;
    if (branch !== null && !laneByBranch.has(branch)) laneByBranch.set(branch, lane);
  }
  // A lane stacks on another when it merges into that lane's branch. Two lanes that
  // target each other would hide both, so a lane only stacks on one that reaches a root.
  const parentOf = (lane: GitGraphLane) => {
    const parent = lane.target === null ? undefined : laneByBranch.get(lane.target);
    return parent === undefined || parent === lane ? null : parent;
  };
  const reachesRoot = (lane: GitGraphLane) => {
    const seen = new Set<GitGraphLane>();
    for (let at: GitGraphLane | null = lane; at !== null; at = parentOf(at)) {
      if (seen.has(at)) return false;
      seen.add(at);
    }
    return true;
  };
  const children = new Map<GitGraphLane, GitGraphLane[]>();
  const roots: GitGraphLane[] = [];
  for (const lane of lanes) {
    const parent = reachesRoot(lane) ? parentOf(lane) : null;
    if (parent === null) {
      roots.push(lane);
      continue;
    }
    const siblings = children.get(parent);
    if (siblings) siblings.push(lane);
    else children.set(parent, [lane]);
  }

  const rootsByGroup = new Map<string, GitGraphLane[]>();
  for (const lane of roots) {
    const key = lane.target ?? (lane.loading ? "\0loading" : "\0unknown");
    const group = rootsByGroup.get(key);
    if (group) group.push(lane);
    else rootsByGroup.set(key, [lane]);
  }
  const rank = (key: string) => (key === "\0loading" ? 2 : key === "\0unknown" ? 1 : 0);
  const ordered = [...rootsByGroup].toSorted(
    ([aKey, a], [bKey, b]) =>
      rank(aKey) - rank(bKey) || b.length - a.length || aKey.localeCompare(bKey),
  );

  let nextColor = ordered.length;
  const flatten = (
    siblings: ReadonlyArray<GitGraphLane>,
    color: number,
    passThrough: ReadonlyArray<number | null>,
  ): GitGraphRow[] =>
    siblings.toSorted(byProgress).flatMap((lane, index, sorted) => {
      const last = index === sorted.length - 1;
      const stacked = children.get(lane) ?? [];
      const childColor = stacked.length > 0 ? nextColor++ : null;
      return [
        { lane, depth: passThrough.length, last, color, childColor, passThrough },
        ...(childColor === null
          ? []
          : flatten(stacked, childColor, [...passThrough, last ? null : color])),
      ];
    });

  return ordered.map(([key, group], color) => ({
    key,
    target: group[0]!.target,
    loading: key === "\0loading",
    color,
    rows: flatten(group, color, []),
  }));
}

export function groupGitGraphLanes(
  lanes: ReadonlyArray<GitGraphLane>,
): ReadonlyArray<GitGraphProject> {
  const byProject = new Map<string, GitGraphLane[]>();
  for (const lane of lanes) {
    const key = `${lane.branch.environmentId}:${lane.branch.projectId}`;
    const project = byProject.get(key);
    if (project) project.push(lane);
    else byProject.set(key, [lane]);
  }
  return [...byProject].map(([key, projectLanes]) => ({
    key,
    environmentId: projectLanes[0]!.branch.environmentId,
    projectId: projectLanes[0]!.branch.projectId,
    branchCount: projectLanes.length,
    groups: groupProjectLanes(projectLanes),
  }));
}
