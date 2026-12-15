/**
 * DesktopForkUpdate - updates a fork build from its own repository. A fork has no signed releases
 * for the system updater, so it builds its branch here and a helper swaps the app after it quits.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The install helper must outlive this process, and Effect's spawner stops a child with its scope.
import * as NodeChildProcess from "node:child_process";

import type { DesktopForkUpdateState } from "@t3tools/contracts";
import { FORK_BRANCH, FORK_REPOSITORY } from "@t3tools/shared/fork";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";

const { logInfo, logWarning } = makeComponentLogger("desktop-fork-update");

const BUILD_SCRIPT = "scripts/fork-update-build.sh";
const COMMIT_LENGTH = 12;

// Runs one command with its output appended to the build log and echoed for progress lines.
const LOGGED_COMMAND = 'set -o pipefail; "$@" 2>&1 | tee -a "$FORK_UPDATE_LOG"';

// Waits for the app to quit, then swaps the bundle. A failed swap puts the old app back.
const INSTALL_SCRIPT = `#!/bin/bash
pid="$1"; bundle="$2"; built="$3"; previous="$4"
for _ in $(seq 1 240); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
kill -0 "$pid" 2>/dev/null && exit 1
sleep 1
rm -rf "$previous"
mkdir -p "$(dirname "$previous")"
if mv "$bundle" "$previous"; then
  mv "$built" "$bundle" || mv "$previous" "$bundle"
fi
open "$bundle"
`;

class DesktopForkUpdateError extends Schema.TaggedError<DesktopForkUpdateError>()(
  "DesktopForkUpdateError",
  { message: Schema.String },
) {}

const PackageMetadata = Schema.Struct({
  t3codeCommitHash: Schema.optional(Schema.String),
  productName: Schema.optional(Schema.String),
});
const decodePackageMetadata = Schema.decodeEffect(Schema.fromJsonString(PackageMetadata));

const ReadyBuild = Schema.Struct({ commit: Schema.String, appPath: Schema.String });
const ReadyBuildJson = Schema.fromJsonString(ReadyBuild);
const decodeReadyBuild = Schema.decodeEffect(ReadyBuildJson);
const encodeReadyBuild = Schema.encodeEffect(ReadyBuildJson);

type BuildStep = NonNullable<DesktopForkUpdateState["step"]>;
const stepFromLine = (line: string): BuildStep | null =>
  line === "::step install" ? "install" : line === "::step build" ? "build" : null;

export class DesktopForkUpdate extends Context.Service<
  DesktopForkUpdate,
  {
    readonly state: Effect.Effect<DesktopForkUpdateState>;
    /** Starts a build of the fork's branch and returns at once; progress arrives as state. */
    readonly build: Effect.Effect<DesktopForkUpdateState>;
    /** Quits the app so the helper can swap in the built one. */
    readonly install: Effect.Effect<DesktopForkUpdateState>;
  }
>()("@t3tools/desktop/app/DesktopForkUpdate") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scope = yield* Effect.scope;
  const path = environment.path;

  const root = path.join(environment.stateDir, "fork-update");
  const sourceDir = path.join(root, "source");
  const outputDir = path.join(root, "output");
  const logPath = path.join(root, "build.log");
  const readyPath = path.join(root, "ready.json");
  const installScriptPath = path.join(root, "install.sh");
  // resourcesPath is <App>.app/Contents/Resources.
  const bundlePath = path.dirname(path.dirname(environment.resourcesPath));
  const bundleName = path.basename(bundlePath);

  const readPackage = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.flatMap(decodePackageMetadata),
      Effect.orElseSucceed(() => ({ t3codeCommitHash: undefined, productName: undefined })),
    );
  const readReady = fs.readFileString(readyPath).pipe(
    Effect.flatMap(decodeReadyBuild),
    Effect.orElseSucceed(() => null),
  );

  const commit =
    (yield* readPackage(path.join(environment.appRoot, "package.json"))).t3codeCommitHash
      ?.slice(0, COMMIT_LENGTH)
      .toLowerCase() ?? null;
  const supported =
    environment.platform === "darwin" &&
    environment.isPackaged &&
    bundleName.endsWith(".app") &&
    commit !== null;

  const ready = supported ? yield* readReady : null;
  const installed = ready !== null && ready.commit === commit;
  if (installed) {
    // The build that was waiting is the one now running.
    yield* fs.remove(outputDir, { recursive: true, force: true }).pipe(Effect.ignore);
    yield* fs.remove(readyPath, { force: true }).pipe(Effect.ignore);
  }
  const waiting =
    ready !== null &&
    !installed &&
    (yield* fs.exists(ready.appPath).pipe(Effect.orElseSucceed(() => false)));

  const stateRef = yield* Ref.make<DesktopForkUpdateState>({
    supported,
    commit,
    status: waiting ? "ready" : "idle",
    step: null,
    builtCommit: waiting ? ready.commit : null,
    message: null,
  });
  const update = (patch: Partial<DesktopForkUpdateState>) =>
    Ref.updateAndGet(stateRef, (state) => ({ ...state, ...patch })).pipe(
      Effect.tap((state) => electronWindow.sendAll(IpcChannels.FORK_UPDATE_STATE_CHANNEL, state)),
    );

  const fail = (message: string) => new DesktopForkUpdateError({ message });

  const run = Effect.fn("DesktopForkUpdate.run")(function* (
    what: string,
    command: string,
    args: ReadonlyArray<string>,
    cwd: string,
  ) {
    const lines = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make("/bin/bash", ["-c", LOGGED_COMMAND, "fork-update", command, ...args], {
            cwd,
            stdin: "ignore",
            stderr: "ignore",
            env: { FORK_UPDATE_LOG: logPath },
            extendEnv: true,
          }),
        );
        const output: Array<string> = [];
        const [, exitCode] = yield* Effect.all(
          [
            handle.stdout.pipe(
              Stream.decodeText(),
              Stream.splitLines,
              Stream.runForEach((line) => {
                if (line.trim().length > 0) output.push(line);
                const step = stepFromLine(line);
                return step === null ? Effect.void : update({ step });
              }),
            ),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        if (exitCode !== 0) {
          return yield* fail(`${what} failed: ${output.at(-1) ?? `exit code ${exitCode}`}`);
        }
        return output;
      }),
    ).pipe(
      Effect.catchTags({
        PlatformError: (error) => Effect.fail(fail(`${what} failed: ${error.message}`)),
      }),
    );
    return lines;
  });

  const bundleIdentifier = (appPath: string) =>
    run(
      "Reading the app identifier",
      "/usr/bin/plutil",
      ["-extract", "CFBundleIdentifier", "raw", path.join(appPath, "Contents", "Info.plist")],
      root,
    ).pipe(Effect.map((lines) => lines.at(-1) ?? ""));

  // Dependencies and build output are several gigabytes, so the checkout keeps only its history.
  const cleanSource = run("Cleaning the source", "git", ["clean", "-fdxq"], sourceDir);

  const runBuild = Effect.gen(function* () {
    yield* fs.makeDirectory(root, { recursive: true });
    yield* fs.writeFileString(logPath, "");
    // git and vp are found on the login shell's PATH, which the app reads after it starts.
    yield* shellEnvironment.awaitDiscovery;

    if (!(yield* fs.exists(path.join(sourceDir, ".git")))) {
      yield* fs.remove(sourceDir, { recursive: true, force: true });
      yield* run(
        "Downloading the source",
        "git",
        [
          "clone",
          // The history is large and only one commit is built.
          "--filter=blob:none",
          "--no-checkout",
          "--single-branch",
          "--branch",
          FORK_BRANCH,
          `https://github.com/${FORK_REPOSITORY}.git`,
          sourceDir,
        ],
        root,
      );
    }
    yield* run(
      "Fetching the latest commit",
      "git",
      ["fetch", "--force", "origin", FORK_BRANCH],
      sourceDir,
    );
    const sha =
      (yield* run("Reading the latest commit", "git", ["rev-parse", "FETCH_HEAD"], sourceDir)).at(
        -1,
      ) ?? "";
    const builtCommit = sha.slice(0, COMMIT_LENGTH).toLowerCase();
    if (builtCommit === commit) {
      return yield* update({ status: "idle", step: null, message: null });
    }
    yield* run(
      "Checking out the latest commit",
      "git",
      ["checkout", "--force", "--detach", sha],
      sourceDir,
    );
    yield* cleanSource;

    // The branch can hold code that is not this app, such as the upstream project before the
    // fork's changes are pushed. Building that would replace this app with a different one.
    const { productName } = yield* readPackage(path.join(sourceDir, "apps/desktop/package.json"));
    if (
      `${productName}.app` !== bundleName ||
      !(yield* fs.exists(path.join(sourceDir, BUILD_SCRIPT)))
    ) {
      return yield* fail(
        `The ${FORK_BRANCH} branch of ${FORK_REPOSITORY} does not build ${bundleName} yet. Push the fork's changes to it first.`,
      );
    }

    const output = yield* run(
      "The build",
      "/bin/bash",
      [BUILD_SCRIPT, environment.resourcesPath, outputDir],
      sourceDir,
    ).pipe(Effect.ensuring(Effect.ignore(cleanSource)));
    const appPath =
      output.findLast((line) => line.startsWith("::app "))?.slice("::app ".length) ?? "";
    if (path.basename(appPath) !== bundleName || !(yield* fs.exists(appPath))) {
      return yield* fail(`The build did not produce ${bundleName}.`);
    }
    if ((yield* bundleIdentifier(appPath)) !== (yield* bundleIdentifier(bundlePath))) {
      return yield* fail(`The build produced a different app than ${bundleName}.`);
    }

    yield* fs.writeFileString(readyPath, yield* encodeReadyBuild({ commit: builtCommit, appPath }));
    yield* logInfo("fork update built", { commit: builtCommit });
    return yield* update({ status: "ready", step: null, builtCommit, message: null });
  }).pipe(
    Effect.timeoutOrElse({
      duration: "60 minutes",
      orElse: () => Effect.fail(fail("The build took longer than an hour and was stopped.")),
    }),
    Effect.catch((error) =>
      logWarning("fork update build failed", { message: error.message }).pipe(
        Effect.andThen(fs.remove(outputDir, { recursive: true, force: true })),
        Effect.andThen(fs.remove(readyPath, { force: true })),
        Effect.ignore,
        Effect.andThen(
          update({
            status: "failed",
            step: null,
            message: `${error.message} Full log: ${logPath}`,
          }),
        ),
      ),
    ),
  );

  const build = Effect.gen(function* () {
    const claimed = yield* Ref.modify(stateRef, (state) =>
      state.supported && state.status !== "building"
        ? [true, { ...state, status: "building" as const, step: "fetch" as const, message: null }]
        : [false, state],
    );
    if (!claimed) return yield* Ref.get(stateRef);
    const state = yield* update({});
    yield* Effect.forkIn(runBuild, scope);
    return state;
  });

  const install = Effect.gen(function* () {
    const state = yield* Ref.get(stateRef);
    const built = yield* readReady;
    if (state.status !== "ready" || built === null) return state;
    yield* fs.writeFileString(installScriptPath, INSTALL_SCRIPT);
    yield* logInfo("installing fork update", { commit: built.commit });
    yield* Effect.sync(() => {
      NodeChildProcess.spawn(
        "/bin/bash",
        [
          installScriptPath,
          String(process.pid),
          bundlePath,
          built.appPath,
          // Not named .app, so the system does not see a second copy of this app to launch.
          path.join(root, "previous", `${bundleName}.backup`),
        ],
        { detached: true, stdio: "ignore" },
      ).unref();
    });
    yield* electronApp.quit;
    return state;
  }).pipe(
    Effect.catch((error) =>
      update({ status: "failed", message: `Could not start the install: ${error.message}` }),
    ),
  );

  return DesktopForkUpdate.of({ state: Ref.get(stateRef), build, install });
});

export const layer = Layer.effect(DesktopForkUpdate, make);
