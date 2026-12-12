import { useAtomValue } from "@effect/atom-react";
import type { DesktopForkUpdateState } from "@t3tools/contracts";
import {
  FORK_BRANCH,
  FORK_REPOSITORY,
  UPSTREAM_BRANCH,
  UPSTREAM_REPOSITORY,
} from "@t3tools/shared/fork";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Atom } from "effect/reactivity";

const forkUpdateBridge = () =>
  typeof window === "undefined" ? undefined : window.desktopBridge?.forkUpdate;

const forkUpdateStateAtom = Atom.make(
  Stream.callback<DesktopForkUpdateState | null>((queue) =>
    Effect.gen(function* () {
      const bridge = forkUpdateBridge();
      if (bridge === undefined) {
        Queue.offerUnsafe(queue, null);
        return yield* Effect.never;
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => bridge.onState((state) => Queue.offerUnsafe(queue, state))),
        (unsubscribe) => Effect.sync(unsubscribe),
      );
      const initial = yield* Effect.promise(() => bridge.getState().catch(() => null));
      if (initial !== null) Queue.offerUnsafe(queue, initial);
      return yield* Effect.never;
    }),
  ),
  { initialValue: null },
).pipe(Atom.keepAlive, Atom.withLabel("desktop:fork-update-state"));

/** The desktop app's own updater state; null in a browser or before the first read. */
export function useForkUpdateState(): DesktopForkUpdateState | null {
  return AsyncResult.getOrElse(useAtomValue(forkUpdateStateAtom), () => null);
}

/** Resolves to null when GitHub cannot answer, such as offline or over its request limit. */
async function readCommitsAhead(range: string, signal: AbortSignal): Promise<number | null> {
  const response = await fetch(
    `https://api.github.com/repos/${FORK_REPOSITORY}/compare/${range}?per_page=1`,
    { headers: { Accept: "application/vnd.github+json" }, signal },
  );
  if (!response.ok) return null;
  const body: unknown = await response.json();
  return typeof body === "object" &&
    body !== null &&
    "ahead_by" in body &&
    typeof body.ahead_by === "number"
    ? body.ahead_by
    : null;
}

/**
 * How many commits `head` has that `base` lacks, re-read every half hour from GitHub's public
 * API. That API allows 60 unsigned requests an hour per address, so this must stay slow.
 */
const commitsAheadAtom = Atom.family((range: string) =>
  Atom.make(
    Stream.tick("30 minutes").pipe(
      Stream.mapEffect(() =>
        Effect.promise((signal) => readCommitsAhead(range, signal).catch(() => null)),
      ),
    ),
    { initialValue: null },
  ).pipe(Atom.keepAlive, Atom.withLabel(`fork:commits-ahead:${range}`)),
);

/** Stands in where there is no build to compare, such as a browser, without asking GitHub. */
const unknownCommitsAtom = Atom.make(Stream.succeed<number | null>(null), {
  initialValue: null,
}).pipe(Atom.withLabel("fork:commits-ahead:unknown"));

/** Commits on the fork's branch that the running build, at `commit`, does not have. */
export const forkCommitsSinceBuildAtom = (commit: string | null) =>
  commit === null ? unknownCommitsAtom : commitsAheadAtom(`${commit}...${FORK_BRANCH}`);

/** Commits on the upstream project's branch that the fork's branch does not have. */
export const upstreamCommitsAheadAtom = commitsAheadAtom(
  `${FORK_BRANCH}...${UPSTREAM_REPOSITORY.replace("/", ":")}:${UPSTREAM_BRANCH}`,
);

export function useCommitsAhead(atom: ReturnType<typeof commitsAheadAtom>): number | null {
  return AsyncResult.getOrElse(useAtomValue(atom), () => null);
}
