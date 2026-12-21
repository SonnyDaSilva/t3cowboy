// oxlint-disable effecttsgo/node-builtin-import -- Effect has no incremental digest.
import * as EffectNodeStream from "@effect/platform-node/NodeStream";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Base64 from "effect/encoding/Base64";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as NodeCrypto from "node:crypto";

import * as ServerConfig from "../config.ts";
import { openZipArchive } from "../zipArchive.ts";

// Update the version, sizes and hashes from each chrome-headless-shell and chrome zip listed at
// https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json
// Never pin below 156.0.8078.70: the shell has no CRLSet and older SPKI blocklists trust
// compromised eMudhra intermediates (crrev.com/c/8627687).
export const VERSION = "158.0.8127.88";

type ChromePlatform = "linux64" | "linux-arm64" | "mac-arm64" | "mac-x64" | "win32" | "win64";

interface BrowserProduct {
  /** The tools directory, and the prefix of the zip and of its root folder. */
  readonly name: string;
  /** Names the product in messages. The headless shell keeps its own wording. */
  readonly label?: string;
  readonly archives: Record<ChromePlatform, { readonly bytes: number; readonly sha256: string }>;
  /** Where the archive keeps the executable, below its root folder. */
  readonly executable: (platform: NodeJS.Platform) => string;
  /** The macOS app bundle is renamed once unpacked; the executable inside keeps its name. */
  readonly macApp?: { readonly archive: string; readonly installed: string };
}

const HEADLESS_SHELL: BrowserProduct = {
  name: "chrome-headless-shell",
  executable: (platform) =>
    platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell",
  archives: {
    linux64: {
      bytes: 132_091_593,
      sha256: "63401333cc587645bfaeea7f0c90958b327d249251e23954a47f30112ca23d5b",
    },
    "linux-arm64": {
      bytes: 129_942_265,
      sha256: "9f89b7ef6574e4bbf6ddda9f17f1fab5626e93d6f7d852653232d0d3554df975",
    },
    "mac-arm64": {
      bytes: 105_060_087,
      sha256: "69320f6869c4defbbdac8b8fa83aef65dc63975e83bbd06899b75dbea5c464b3",
    },
    "mac-x64": {
      bytes: 112_314_759,
      sha256: "dc1ac31965cb2ec7794aed8c66127aceea304ae15353cd56fc4b8bde44091548",
    },
    win32: {
      bytes: 122_509_314,
      sha256: "936ad5e7f530bdd66b7261d0a2ceed76b057d429cf31b770a95fd903a7969856",
    },
    win64: {
      bytes: 127_879_225,
      sha256: "e935ea2d4633495b5e9ab7bc66bcd982806329c0ee9ecbafc1ac9596a3b34cdb",
    },
  },
};

const T3_CHROME_LABEL = "T3 Chrome";
const T3_CHROME: BrowserProduct = {
  name: "chrome",
  label: T3_CHROME_LABEL,
  executable: (platform) =>
    platform === "darwin"
      ? "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
      : platform === "win32"
        ? "chrome.exe"
        : "chrome",
  macApp: { archive: "Google Chrome for Testing.app", installed: `${T3_CHROME_LABEL}.app` },
  archives: {
    linux64: {
      bytes: 208_082_347,
      sha256: "59e3b43f8b3aaa292238fbdcfb36a93127debd53e212510dcdc2cc8812b4b57e",
    },
    "linux-arm64": {
      bytes: 205_794_810,
      sha256: "91669b5de79af808d498037dd974e4b09461776a1b5240b3bb656abd17e5d3ab",
    },
    "mac-arm64": {
      bytes: 200_337_306,
      sha256: "6caf16b007aafaf6d4a4db252262be8ebbf0d91a2af005257e388996dbe463d6",
    },
    "mac-x64": {
      bytes: 213_548_436,
      sha256: "4529a2bdbea10cf69f79b8b0ff43a5a23e8dc8b033da85cbe873afb81855579a",
    },
    win32: {
      bytes: 196_213_788,
      sha256: "b994ff42d7b4b6c90bf66e13d7f4653ee4bb88dd5677e08241c2f3f01a61e877",
    },
    win64: {
      bytes: 214_931_627,
      sha256: "fda73ca9ffc7f02c5c85165cb472152540a76a7cecd8ec11314ea781e4454109",
    },
  },
};

const chromePlatform = (
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): ChromePlatform | null => {
  switch (platform) {
    case "linux":
      return arch === "x64" ? "linux64" : arch === "arm64" ? "linux-arm64" : null;
    case "darwin":
      return arch === "arm64" ? "mac-arm64" : arch === "x64" ? "mac-x64" : null;
    case "win32":
      // There is no Windows arm64 build; Windows on Arm runs the x64 one under emulation.
      return arch === "ia32" ? "win32" : arch === "x64" || arch === "arm64" ? "win64" : null;
    default:
      return null;
  }
};

export interface PreviewBrowserRelease {
  readonly version: string;
  readonly platform: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

const pinnedRelease = (
  product: BrowserProduct,
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): PreviewBrowserRelease | null => {
  const chrome = chromePlatform(platform, arch);
  return chrome === null
    ? null
    : {
        version: VERSION,
        platform: chrome,
        url: `https://storage.googleapis.com/chrome-for-testing-public/${VERSION}/${chrome}/${product.name}-${chrome}.zip`,
        ...product.archives[chrome],
      };
};

const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);

export class PreviewBrowserInstallError extends Schema.TaggedError<PreviewBrowserInstallError>()(
  "PreviewBrowserInstallError",
  {
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    product: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return `T3 could not install ${this.product ?? "its headless browser"}: ${this.detail} Try again.`;
  }
}
const isInstallError = Schema.is(PreviewBrowserInstallError);

export class PreviewBrowserInstallingError extends Schema.TaggedError<PreviewBrowserInstallingError>()(
  "PreviewBrowserInstallingError",
  {
    downloadedBytes: Schema.Number,
    totalBytes: Schema.Number,
    unpacking: Schema.Boolean,
    product: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    const progress = this.unpacking
      ? "unpacking"
      : `${megabytes(this.downloadedBytes)} of ${megabytes(this.totalBytes)} MB downloaded`;
    return `T3 is installing ${this.product ?? "its headless browser"} (${progress}). Try again in a minute.`;
  }
}

export class PreviewBrowserUnsupportedError extends Schema.TaggedError<PreviewBrowserUnsupportedError>()(
  "PreviewBrowserUnsupportedError",
  { platform: Schema.String, arch: Schema.String, product: Schema.optional(Schema.String) },
) {
  override get message(): string {
    const host = `${this.platform}-${this.arch}`;
    return this.product === undefined
      ? `T3's headless browser is not available on ${host}: Chrome for Testing has no headless shell for it.`
      : `${this.product} is not available on ${host}: Chrome for Testing has no build for it.`;
  }
}

export class PreviewBrowser extends Context.Service<
  PreviewBrowser,
  {
    /** Starts installation on first call; returns progress after a bounded wait while installation continues. */
    readonly executable: Effect.Effect<
      string,
      PreviewBrowserInstallError | PreviewBrowserInstallingError | PreviewBrowserUnsupportedError
    >;
    readonly installed: Effect.Effect<Option.Option<string>>;
  }
>()("t3/preview/PreviewBrowser") {}

/** The full Chrome for Testing build, launched as the headed T3 Chrome window. */
export class T3Chrome extends Context.Service<T3Chrome, PreviewBrowser["Service"]>()(
  "t3/preview/PreviewBrowser/T3Chrome",
) {}

export interface PreviewBrowserOptions {
  readonly baseDir: string;
  readonly release?: PreviewBrowserRelease | null;
  /** How long a caller waits on an install in progress. Provider tool calls time out near 60s. */
  readonly wait?: Duration.Input;
}

const DOWNLOAD_TIMEOUT = "15 minutes";
const STAGING_STALE_AFTER_MS = 60 * 60_000;
const SYMLINK = 0o120000;
const MAX_LINK_TARGET_BYTES = 1024;

type InstallState =
  | { readonly _tag: "idle" }
  | {
      readonly _tag: "installing";
      readonly done: Deferred.Deferred<string, PreviewBrowserInstallError>;
    }
  | { readonly _tag: "installed"; readonly executable: string }
  | { readonly _tag: "failed"; readonly error: PreviewBrowserInstallError };

const makeInstaller = Effect.fn("PreviewBrowser.makeInstaller")(function* (
  product: BrowserProduct,
  options: PreviewBrowserOptions,
  brandMacApp?: (app: string) => Effect.Effect<void>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  // Installs belong to the service, so they finish even when no caller is still waiting.
  const serviceScope = yield* Effect.scope;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const release =
    options.release === undefined ? pinnedRelease(product, platform, arch) : options.release;
  const wait = options.wait ?? "45 seconds";
  const installRoot = path.join(
    options.baseDir,
    "tools",
    product.name,
    release?.platform ?? `${platform}-${arch}`,
  );
  const archiveExecutable = product.executable(platform);
  const macApp = platform === "darwin" ? product.macApp : undefined;
  const installedParts = (
    macApp === undefined
      ? archiveExecutable
      : `${macApp.installed}${archiveExecutable.slice(macApp.archive.length)}`
  ).split("/");
  const installError = (detail: string, cause?: unknown) =>
    new PreviewBrowserInstallError({ detail, cause, product: product.label });
  const wrapFailure = (detail: string) => (cause: unknown) =>
    isInstallError(cause) ? cause : installError(detail, cause);
  const gate = yield* Semaphore.make(1);
  let state: InstallState = { _tag: "idle" };
  const progress = { downloadedBytes: 0, unpacking: false };

  const installedExecutable = (release: PreviewBrowserRelease) => {
    const executable = path.join(installRoot, release.version, ...installedParts);
    return fs.stat(executable).pipe(
      Effect.map((info) =>
        info.type === "File" && (platform === "win32" || (info.mode & 0o111) !== 0)
          ? Option.some(executable)
          : Option.none<string>(),
      ),
      Effect.orElseSucceed(() => Option.none<string>()),
    );
  };

  const download = Effect.fn("PreviewBrowser.download")(
    function* (release: PreviewBrowserRelease, archivePath: string) {
      const response = yield* http
        .execute(HttpClientRequest.get(release.url))
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      const contentLength = response.headers["content-length"];
      const contentEncoding = response.headers["content-encoding"]?.trim().toLowerCase();
      if (
        (contentEncoding === undefined || contentEncoding === "identity") &&
        contentLength !== undefined &&
        Number(contentLength) !== release.bytes
      ) {
        return yield* installError("The download size did not match the pinned release.");
      }
      const hash = NodeCrypto.createHash("sha256");
      yield* response.stream.pipe(
        Stream.tap((chunk) =>
          Effect.suspend(() => {
            progress.downloadedBytes += chunk.byteLength;
            if (progress.downloadedBytes > release.bytes) {
              return Effect.fail(installError("The download was larger than the pinned release."));
            }
            hash.update(chunk);
            return Effect.void;
          }),
        ),
        Stream.run(fs.sink(archivePath, { flag: "wx", mode: 0o600 })),
      );
      if (progress.downloadedBytes !== release.bytes || hash.digest("hex") !== release.sha256) {
        return yield* installError(
          "The download failed its size or SHA-256 check. Nothing was installed.",
        );
      }
    },
    Effect.timeout(DOWNLOAD_TIMEOUT),
    Effect.mapError(
      wrapFailure(
        "The download from storage.googleapis.com failed. Check this machine's network access.",
      ),
    ),
  );

  const extract = Effect.fn("PreviewBrowser.extract")(
    function* (release: PreviewBrowserRelease, archivePath: string, destination: string) {
      const archive = yield* openZipArchive(archivePath, installError);
      const unsafe = installError("The archive contains an unexpected or unsafe entry.");
      const root = `${product.name}-${release.platform}/`;
      yield* fs.makeDirectory(destination);
      const links = new Set<string>();
      let foundExecutable = false;
      for (;;) {
        const entry = yield* archive.next;
        if (!entry) break;
        const unixMode = entry.externalFileAttributes >>> 16;
        const unixType = unixMode & 0o170000;
        const isDirectory = entry.fileName.endsWith("/");
        const isLink = unixType === SYMLINK && !isDirectory && platform !== "win32";
        const relative = entry.fileName.startsWith(root) ? entry.fileName.slice(root.length) : null;
        const target = relative === null ? null : path.resolve(destination, relative);
        const parts = relative?.split("/") ?? [];
        if (
          relative === null ||
          target === null ||
          (relative !== "" && !target.startsWith(`${destination}${path.sep}`)) ||
          parts.includes("..") ||
          // Nothing is written or linked through a link.
          parts.some((_, index) => index > 0 && links.has(parts.slice(0, index).join("/"))) ||
          (unixType !== 0 && !isLink && unixType !== (isDirectory ? 0o040000 : 0o100000)) ||
          (entry.generalPurposeBitFlag & 1) !== 0 ||
          ![0, 8].includes(entry.compressionMethod)
        ) {
          return yield* unsafe;
        }
        if (isDirectory) {
          yield* fs.makeDirectory(target, { recursive: true });
          continue;
        }
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        const contents = archive.streamEntry(entry).pipe(
          Effect.map((readable) =>
            EffectNodeStream.fromReadable<Uint8Array, PreviewBrowserInstallError>({
              evaluate: () => readable,
              onError: wrapFailure("Could not unpack the browser."),
            }),
          ),
          Stream.unwrap,
        );
        if (isLink) {
          if (entry.uncompressedSize > MAX_LINK_TARGET_BYTES) return yield* unsafe;
          const linkTarget = yield* contents.pipe(Stream.decodeText(), Stream.mkString);
          // A target that only descends cannot leave the destination, even through other links.
          if (
            linkTarget === "" ||
            linkTarget.includes("\0") ||
            path.isAbsolute(linkTarget) ||
            linkTarget.split("/").includes("..")
          ) {
            return yield* unsafe;
          }
          yield* fs.symlink(linkTarget, target);
          links.add(relative);
          continue;
        }
        yield* contents.pipe(Stream.run(fs.sink(target, { flag: "wx" })));
        // The binary and its shared libraries carry exec bits in the archive.
        if (platform !== "win32" && (unixMode & 0o777) !== 0) {
          yield* fs.chmod(target, unixMode & 0o777);
        }
        if (relative === archiveExecutable) foundExecutable = true;
      }
      if (!foundExecutable) {
        return yield* installError(`The archive does not contain ${product.name}.`);
      }
    },
    Effect.scoped,
    Effect.mapError(
      wrapFailure("Could not unpack the browser. Check free disk space in T3's home directory."),
    ),
  );

  const install = Effect.fn("PreviewBrowser.install")(
    function* (release: PreviewBrowserRelease) {
      yield* Effect.gen(function* () {
        yield* fs.makeDirectory(installRoot, { recursive: true });
        // Staging shares the install root's filesystem so publishing is one rename.
        const staging = yield* fs.makeTempDirectoryScoped({
          directory: installRoot,
          prefix: ".install-",
        });
        const archivePath = path.join(staging, "download.zip");
        const unpacked = path.join(staging, "browser");
        yield* download(release, archivePath);
        progress.unpacking = true;
        yield* extract(release, archivePath, unpacked);
        // Branded while staged, so a published install always has its final executable path.
        if (macApp !== undefined) {
          const app = path.join(unpacked, macApp.installed);
          yield* fs.rename(path.join(unpacked, macApp.archive), app);
          if (brandMacApp !== undefined) yield* brandMacApp(app);
        }
        const destination = path.join(installRoot, release.version);
        yield* fs.remove(destination, { recursive: true, force: true });
        yield* fs.rename(unpacked, destination);
      }).pipe(Effect.scoped);
      // Shared homes may still use the newest other version or staging directories touched within the last hour.
      const entries = yield* fs.readDirectory(installRoot);
      const previous = entries
        .filter((name) => name !== release.version && !name.startsWith("."))
        .toSorted((left, right) => right.localeCompare(left, "en", { numeric: true }))[0];
      const now = yield* Clock.currentTimeMillis;
      yield* Effect.forEach(
        entries.filter((name) => name !== release.version && name !== previous),
        (name) =>
          Effect.gen(function* () {
            const target = path.join(installRoot, name);
            if (name.startsWith(".install-")) {
              const info = yield* fs.stat(target);
              const modifiedAt = Option.match(info.mtime, {
                onNone: () => now,
                onSome: (date) => date.getTime(),
              });
              if (now - modifiedAt < STAGING_STALE_AFTER_MS) return;
            }
            yield* fs.remove(target, { recursive: true, force: true });
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not remove an old preview browser.", { name, cause }),
            ),
          ),
        { discard: true },
      );
      return path.join(installRoot, release.version, ...installedParts);
    },
    Effect.mapError(wrapFailure("Could not save the browser in T3's home directory.")),
  );

  const join = (release: PreviewBrowserRelease) =>
    gate.withPermit(
      Effect.gen(function* () {
        if (state._tag === "installing") return state;
        if (state._tag === "failed") {
          const failed = state;
          state = { _tag: "idle" };
          return failed;
        }
        const installed = yield* installedExecutable(release);
        if (Option.isSome(installed)) {
          state = { _tag: "installed", executable: installed.value };
          return state;
        }
        const done = yield* Deferred.make<string, PreviewBrowserInstallError>();
        progress.downloadedBytes = 0;
        progress.unpacking = false;
        const installing: InstallState = { _tag: "installing", done };
        state = installing;
        yield* install(release).pipe(
          Effect.onExit((exit) =>
            gate
              .withPermit(
                Effect.sync(() => {
                  state = Exit.isSuccess(exit)
                    ? { _tag: "installed", executable: exit.value }
                    : {
                        _tag: "failed",
                        error: Option.getOrElse(Cause.findErrorOption(exit.cause), () =>
                          installError("The install stopped."),
                        ),
                      };
                }),
              )
              .pipe(Effect.andThen(Deferred.done(done, exit))),
          ),
          Effect.ignoreCause,
          Effect.interruptible,
          Effect.forkIn(serviceScope),
        );
        return installing;
      }),
    );

  const clearFailure = (error: PreviewBrowserInstallError) =>
    gate.withPermit(
      Effect.sync(() => {
        if (state._tag === "failed" && state.error === error) state = { _tag: "idle" };
      }),
    );

  const executable = Effect.gen(function* () {
    if (release === null) {
      return yield* new PreviewBrowserUnsupportedError({ platform, arch, product: product.label });
    }
    const current = yield* join(release);
    switch (current._tag) {
      case "installed":
        return current.executable;
      case "failed":
        return yield* current.error;
      case "installing":
        return yield* Deferred.await(current.done).pipe(
          Effect.tapError(clearFailure),
          Effect.timeoutOrElse({
            duration: wait,
            orElse: () =>
              Effect.fail(
                new PreviewBrowserInstallingError({
                  downloadedBytes: progress.downloadedBytes,
                  totalBytes: release.bytes,
                  unpacking: progress.unpacking,
                  product: product.label,
                }),
              ),
          }),
        );
    }
  }).pipe(Effect.withSpan("PreviewBrowser.executable"));

  const installed = release === null ? Effect.succeedNone : installedExecutable(release);

  return { executable, installed } satisfies PreviewBrowser["Service"];
});

export const makePreviewBrowser = Effect.fn("PreviewBrowser.make")(function* (
  options: PreviewBrowserOptions,
) {
  return PreviewBrowser.of(yield* makeInstaller(HEADLESS_SHELL, options));
});

const BRAND_TOOL_TIMEOUT = "20 seconds";
// The embedded art is 512px, so the set stops short of icon_512x512@2x.
const ICONSET = [
  ...[16, 32, 128, 256].flatMap((size) => [
    { pixels: size, file: `icon_${size}x${size}.png` },
    { pixels: size * 2, file: `icon_${size}x${size}@2x.png` },
  ]),
  { pixels: 512, file: "icon_512x512.png" },
];

export const makeT3Chrome = Effect.fn("T3Chrome.make")(function* (options: PreviewBrowserOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const succeeds = (command: string, args: ReadonlyArray<string>) =>
    spawner
      .exitCode(
        ChildProcess.make(command, args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }),
      )
      .pipe(
        Effect.timeout(BRAND_TOOL_TIMEOUT),
        Effect.map((exitCode) => exitCode === 0),
        Effect.orElseSucceed(() => false),
      );

  const writeIcon = Effect.fn("T3Chrome.writeIcon")(
    function* (app: string) {
      const { T3_CHROME_ICON_PNG_BASE64 } = yield* Effect.promise(
        () => import("./T3ChromeIcon.ts"),
      );
      const work = yield* fs.makeTempDirectoryScoped({ prefix: "t3-chrome-icon-" });
      const source = path.join(work, "icon.png");
      const iconset = path.join(work, "icon.iconset");
      const icns = path.join(work, "app.icns");
      yield* fs.writeFile(
        source,
        yield* Effect.fromResult(Base64.decode(T3_CHROME_ICON_PNG_BASE64)),
      );
      yield* fs.makeDirectory(iconset);
      for (const { pixels, file } of ICONSET) {
        const size = String(pixels);
        const resized = yield* succeeds("/usr/bin/sips", [
          "-z",
          size,
          size,
          source,
          "--out",
          path.join(iconset, file),
        ]);
        if (!resized) return false;
      }
      if (!(yield* succeeds("/usr/bin/iconutil", ["-c", "icns", iconset, "-o", icns]))) {
        return false;
      }
      yield* fs.copyFile(icns, path.join(app, "Contents", "Resources", "app.icns"));
      return true;
    },
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );

  // Best effort: Chrome for Testing is ad-hoc signed with no sealed resources, so it launches either way.
  const brandMacApp = Effect.fn("T3Chrome.brandMacApp")(function* (app: string) {
    const infoPlist = path.join(app, "Contents", "Info.plist");
    const edits = [
      ["-replace", "CFBundleName", "-string", T3_CHROME_LABEL],
      ["-replace", "CFBundleDisplayName", "-string", T3_CHROME_LABEL],
      ["-remove", "LSHasLocalizedDisplayName"],
      // Otherwise macOS takes the icon from Assets.car instead of app.icns.
      ["-remove", "CFBundleIconName"],
    ];
    for (const edit of edits) {
      if (!(yield* succeeds("/usr/bin/plutil", [...edit, infoPlist]))) {
        yield* Effect.logWarning("Could not rename T3 Chrome in its Info.plist.", {
          key: edit[1],
        });
      }
    }
    if (!(yield* writeIcon(app))) {
      yield* Effect.logWarning("Could not replace T3 Chrome's app icon.");
    }
  });

  return T3Chrome.of(yield* makeInstaller(T3_CHROME, options, brandMacApp));
});

export const layer = Layer.effect(
  PreviewBrowser,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* makePreviewBrowser({ baseDir: config.baseDir });
  }),
);

export const t3ChromeLayer = Layer.effect(
  T3Chrome,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* makeT3Chrome({ baseDir: config.baseDir });
  }),
);
