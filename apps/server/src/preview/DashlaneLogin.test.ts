import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { ChildProcessSpawner } from "effect/process";

import type * as ProcessRunner from "../processRunner.ts";
import { loginSiteOf, readLogin } from "./DashlaneLogin.ts";

const vault = [
  { id: "{1}", url: "https://accounts.zoho.eu/signin", login: "sam", password: "zoho-pw" },
  { id: "{2}", url: "https://zoho.eu.example.com", login: "sam", password: "lookalike-pw" },
  { id: "{3}", url: "github.com", login: "work", password: "work-pw", otpSecret: "seed" },
  { id: "{4}", url: "https://github.com/login", login: "home", password: "home-pw" },
];

/** Answers like the CLI: any URL that contains the text matches. */
const runner: ProcessRunner.ProcessRunner["Service"] = {
  run: ({ args }) =>
    Effect.succeed({
      stdout: args.includes("otp")
        ? "123456\n"
        : `Syncing\n${JSON.stringify(vault.filter(({ url }) => url.includes(args[1]!.slice(4))))}\n`,
      stderr: "",
      code: ChildProcessSpawner.ExitCode(0),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    }),
};

it.effect("a saved login only goes to the site it belongs to", () =>
  Effect.gen(function* () {
    expect(loginSiteOf("https://crm.zoho.eu/crm")).toBe("zoho.eu");
    expect(loginSiteOf("https://zoho.eu.evil.com/")).toBe("evil.com");
    expect(loginSiteOf("https://someone.github.io/")).toBe("someone.github.io");
    expect(loginSiteOf("http://zoho.eu/")).toBeNull();

    expect(yield* readLogin(runner, { site: "zoho.eu", field: "password" })).toBe("zoho-pw");
    const unsaved = yield* readLogin(runner, { site: "evil.com", field: "password" }).pipe(
      Effect.flip,
    );
    expect(unsaved.message).toContain("no login saved for evil.com");
  }),
);

it.effect("several accounts for one site are named without their passwords", () =>
  Effect.gen(function* () {
    const ambiguous = yield* readLogin(runner, { site: "github.com", field: "password" }).pipe(
      Effect.flip,
    );
    expect(ambiguous.message).toContain("work, home");
    expect(ambiguous.message).not.toContain("-pw");
    const work = { site: "github.com", account: "Work" } as const;
    expect(yield* readLogin(runner, { ...work, field: "password" })).toBe("work-pw");
    expect(yield* readLogin(runner, { ...work, field: "otp" })).toBe("123456");
  }),
);
