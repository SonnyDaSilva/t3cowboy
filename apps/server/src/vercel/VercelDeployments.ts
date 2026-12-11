import {
  type VercelDeployment,
  type VercelDeploymentsSnapshot,
  type VercelDeploymentState,
  VercelError,
  type VercelListProjectsInput,
  type VercelPinnedProject,
  type VercelProjectList,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as RcRef from "effect/RcRef";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as Settings from "../serverSettings.ts";

const VERCEL_API = "https://api.vercel.com";
const BUILDING_POLL_INTERVAL = "5 seconds";
const IDLE_POLL_INTERVAL = "15 seconds";

const ApiDeployments = Schema.Struct({
  deployments: Schema.Array(
    Schema.Struct({
      uid: Schema.String,
      created: Schema.Number,
      // The list has named this field both ways across API versions.
      state: Schema.optional(Schema.String),
      readyState: Schema.optional(Schema.String),
      inspectorUrl: Schema.optional(Schema.NullOr(Schema.String)),
      meta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
});

const ApiTeams = Schema.Struct({
  teams: Schema.Array(Schema.Struct({ id: Schema.String, slug: Schema.String })),
});

const ApiProjects = Schema.Struct({
  projects: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
});

const EMPTY_SNAPSHOT: VercelDeploymentsSnapshot = { projects: [], tokenRejected: false };

/** A reference, so a server assembled without `layer`, as most tests are, reports nothing. */
export class VercelDeployments extends Context.Reference<{
  /** Every project a token can read, across its teams. */
  readonly listProjects: (
    input: VercelListProjectsInput,
  ) => Effect.Effect<VercelProjectList, VercelError>;
  /** The pinned projects' newest deployments. Vercel is polled only while someone is subscribed. */
  readonly watch: Stream.Stream<VercelDeploymentsSnapshot>;
}>("t3/vercel/VercelDeployments", {
  defaultValue: () => ({
    listProjects: () => Effect.fail(new VercelError({ reason: "noToken" })),
    watch: Stream.make(EMPTY_SNAPSHOT),
  }),
}) {}

function deploymentState(raw: string | undefined): VercelDeploymentState {
  switch (raw) {
    case "READY":
      return "ready";
    case "ERROR":
      return "failed";
    case "QUEUED":
    case "INITIALIZING":
    case "BUILDING":
      return "building";
    default:
      return "canceled";
  }
}

function deploymentBranch(meta: Readonly<Record<string, unknown>> | undefined): string | null {
  for (const key of ["githubCommitRef", "gitlabCommitRef", "bitbucketCommitRef"]) {
    const branch = meta?.[key];
    if (typeof branch === "string" && branch.length > 0) return branch;
  }
  return null;
}

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const settingsService = yield* Settings.ServerSettingsService;
  const stateRef = yield* Ref.make(EMPTY_SNAPSHOT);
  const changes = yield* Effect.acquireRelease(
    PubSub.unbounded<VercelDeploymentsSnapshot>(),
    PubSub.shutdown,
  );

  const readConfig = settingsService.getSettings.pipe(
    Effect.map(({ vercel }) => vercel),
    Effect.orElseSucceed(() => ({ token: "", projects: [] as ReadonlyArray<VercelPinnedProject> })),
  );

  /** Bounds one step of a request, and reports whatever stopped it as Vercel being out of reach. */
  const reachVercel = <A, E, R>(effect: Effect.Effect<A, E, R>, path: string) =>
    effect.pipe(
      Effect.timeout("10 seconds"),
      Effect.tapError((cause) => Effect.logDebug("vercel request failed", { path, cause })),
      Effect.mapError(() => new VercelError({ reason: "unavailable" })),
    );

  const getJson = Effect.fn("VercelDeployments.getJson")(function* <S extends Schema.Top>(
    token: string,
    path: string,
    params: Readonly<Record<string, string>>,
    schema: S,
  ) {
    yield* Effect.annotateCurrentSpan({ path });
    const response = yield* reachVercel(
      http.execute(
        HttpClientRequest.get(`${VERCEL_API}${path}`).pipe(
          HttpClientRequest.setUrlParams(params),
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.acceptJson,
        ),
      ),
      path,
    );
    // Vercel answers an invalid token with 403 as well as 401.
    if (response.status === 401 || response.status === 403) {
      return yield* new VercelError({ reason: "tokenRejected" });
    }
    if (response.status < 200 || response.status >= 300) {
      return yield* new VercelError({ reason: "unavailable" });
    }
    return yield* reachVercel(HttpClientResponse.schemaBodyJson(schema)(response), path);
  });

  const readNewestDeployment = Effect.fn("VercelDeployments.readNewestDeployment")(function* (
    token: string,
    project: VercelPinnedProject,
  ) {
    const { deployments } = yield* getJson(
      token,
      "/v6/deployments",
      { projectId: project.projectId, teamId: project.teamId, limit: "1" },
      ApiDeployments,
    );
    const newest = deployments[0];
    if (newest === undefined) return null;
    return {
      id: newest.uid,
      state: deploymentState(newest.state ?? newest.readyState),
      branch: deploymentBranch(newest.meta),
      createdAt: newest.created,
      // Clients open this link, so only Vercel's own pages pass.
      url: newest.inspectorUrl?.startsWith("https://vercel.com/") ? newest.inspectorUrl : null,
    } satisfies VercelDeployment;
  });

  const publish = Effect.fn("VercelDeployments.publish")(function* (
    next: VercelDeploymentsSnapshot,
  ) {
    const changed = yield* Ref.modify(stateRef, (previous) =>
      JSON.stringify(previous) === JSON.stringify(next) ? [false, previous] : [true, next],
    );
    if (changed) yield* PubSub.publish(changes, next);
  });

  // Serialized so a slow read of old settings cannot overwrite a newer one.
  const refreshLock = yield* Semaphore.make(1);
  const refresh = Effect.gen(function* () {
    const { token, projects } = yield* readConfig;
    if (token === "" || projects.length === 0) return yield* publish(EMPTY_SNAPSHOT);
    const reads = yield* Effect.forEach(
      projects,
      (project) => readNewestDeployment(token, project).pipe(Effect.result),
      { concurrency: 4 },
    );
    const previous = yield* Ref.get(stateRef);
    yield* publish({
      projects: projects.map((project, index) => {
        const read = reads[index];
        return {
          projectId: project.projectId,
          name: project.name,
          // A failed read keeps the last reading rather than blanking a build in progress.
          deployment:
            read?._tag === "Success"
              ? read.success
              : (previous.projects.find((entry) => entry.projectId === project.projectId)
                  ?.deployment ?? null),
        };
      }),
      tokenRejected: reads.every(
        (read) => read._tag === "Failure" && read.failure.reason === "tokenRejected",
      ),
    });
  }).pipe(
    refreshLock.withPermits(1),
    Effect.withSpan("VercelDeployments.refresh"),
    Effect.ignoreCause({ log: true }),
  );

  const poll = Effect.forever(
    refresh.pipe(
      Effect.andThen(Ref.get(stateRef)),
      Effect.flatMap(({ projects }) =>
        Effect.sleep(
          projects.some((project) => project.deployment?.state === "building")
            ? BUILDING_POLL_INTERVAL
            : IDLE_POLL_INTERVAL,
        ),
      ),
    ),
  );

  const refreshOnSettingsChange = Effect.gen(function* () {
    const settingsChanges = yield* settingsService.subscribeChanges;
    yield* settingsChanges.pipe(
      Stream.map(({ vercel }) => JSON.stringify(vercel)),
      Stream.changes,
      Stream.runForEach(() => refresh),
    );
  });

  // Held by each subscriber; the short idle time keeps a reconnecting client from restarting it.
  const poller = yield* RcRef.make({
    acquire: Effect.all([Effect.forkScoped(poll), Effect.forkScoped(refreshOnSettingsChange)], {
      discard: true,
    }),
    idleTimeToLive: "5 seconds",
  });

  const listProjects = Effect.fn("VercelDeployments.listProjects")(function* (
    input: VercelListProjectsInput,
  ) {
    const token = input.token?.trim() || (yield* readConfig).token;
    if (token === "") return yield* new VercelError({ reason: "noToken" });
    const { teams } = yield* getJson(token, "/v2/teams", { limit: "100" }, ApiTeams);
    const projects = yield* Effect.forEach(
      teams,
      (team) =>
        getJson(token, "/v9/projects", { teamId: team.id, limit: "100" }, ApiProjects).pipe(
          Effect.map((page) =>
            page.projects.map((project) => ({
              projectId: project.id,
              teamId: team.id,
              teamSlug: team.slug,
              name: project.name,
            })),
          ),
          // One team can refuse a token the others accept, such as one behind SSO.
          Effect.orElseSucceed((): VercelProjectList => []),
        ),
      { concurrency: 4 },
    );
    return projects.flat();
  });

  return {
    listProjects,
    watch: Stream.unwrap(
      Effect.gen(function* () {
        yield* RcRef.get(poller);
        const subscription = yield* PubSub.subscribe(changes);
        const snapshot = yield* Ref.get(stateRef);
        return Stream.concat(Stream.make(snapshot), Stream.fromSubscription(subscription));
      }),
    ),
  } satisfies typeof VercelDeployments.Service;
});

export const layer = Layer.effect(VercelDeployments, make);
