import type { PreviewAutomationLoginInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { parse } from "tldts";

import type * as ProcessRunner from "../processRunner.ts";

/** Reading the vault can wait on Touch ID. */
const VAULT_TIMEOUT = "50 seconds";
const MAX_LISTED_ACCOUNTS = 10;

/** Its message reaches the agent, so it never quotes the CLI's output. */
export class DashlaneLoginError extends Schema.TaggedError<DashlaneLoginError>()(
  "DashlaneLoginError",
  { message: Schema.String },
) {}

const Credential = Schema.Struct({
  id: Schema.String,
  url: Schema.optional(Schema.String),
  login: Schema.optional(Schema.String),
  email: Schema.optional(Schema.String),
  password: Schema.optional(Schema.String),
  otpSecret: Schema.optional(Schema.String),
  otpUrl: Schema.optional(Schema.String),
});
type Credential = typeof Credential.Type;
const decodeCredentials = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Credential)),
);

const fail = (message: string) => new DashlaneLoginError({ message });

/** Sites that share a host, such as github.io pages, stay apart. */
const siteOf = (url: string) => parse(url, { allowPrivateDomains: true }).domain;

/** The registrable domain logins may be typed into, or null for a page that must not get one. */
export const loginSiteOf = (pageUrl: string) =>
  URL.parse(pageUrl)?.protocol === "https:" ? siteOf(pageUrl) : null;

const accountsOf = (credential: Credential) =>
  [credential.login, credential.email].flatMap((account) => (account ? [account] : []));

/** One field of the user's saved login for `site`. The site comes from the page, never the agent. */
export const readLogin = Effect.fn("DashlaneLogin.read")(function* (
  runner: ProcessRunner.ProcessRunner["Service"],
  input: {
    readonly site: string;
    readonly field: PreviewAutomationLoginInput["field"];
    readonly account?: string | undefined;
  },
) {
  const dcli = (args: ReadonlyArray<string>) =>
    runner.run({ command: "dcli", args, stdin: "", timeout: VAULT_TIMEOUT }).pipe(
      Effect.catchTags({
        ProcessSpawnError: () =>
          fail("The Dashlane CLI is not installed. Ask the user to install `dcli`."),
        ProcessTimeoutError: () =>
          fail("Dashlane did not answer in time. The user may have missed its Touch ID prompt."),
      }),
      Effect.catchIf(
        (error) => error._tag !== "DashlaneLoginError",
        () => fail("The Dashlane CLI could not be read."),
      ),
      Effect.flatMap(({ code, stdout }) =>
        code === 0
          ? // A sync that runs first can print its own lines.
            Effect.succeed(stdout.trim().split("\n").at(-1) ?? "")
          : fail(
              "Dashlane did not unlock. The user cancelled Touch ID, or must sign in by running `dcli sync` in a terminal.",
            ),
      ),
    );

  const credentials = yield* dcli(["password", `url=${input.site}`, "-o", "json"]).pipe(
    Effect.flatMap((output) =>
      decodeCredentials(output).pipe(
        Effect.mapError(() => fail("The Dashlane CLI gave an answer T3 Code cannot read.")),
      ),
    ),
  );
  // The CLI matches any URL that contains the text, such as zoho.eu.example.com.
  const saved = credentials.filter(({ url }) => url !== undefined && siteOf(url) === input.site);
  if (saved.length === 0) {
    return yield* fail(`Dashlane has no login saved for ${input.site}.`);
  }
  const wanted = input.account?.toLowerCase();
  const matches =
    wanted === undefined
      ? saved
      : saved.filter((credential) =>
          accountsOf(credential).some((account) => account.toLowerCase() === wanted),
        );
  const [credential] = matches;
  if (credential === undefined || matches.length > 1) {
    const accounts = [...new Set(saved.flatMap((entry) => accountsOf(entry).slice(0, 1)))];
    return yield* fail(
      credential !== undefined && accounts.length < 2
        ? `Dashlane has more than one login saved for ${input.site} with the same account. Ask the user to remove the old one.`
        : `Pass \`account\` as one of the logins Dashlane has for ${input.site}: ${accounts.slice(0, MAX_LISTED_ACCOUNTS).join(", ")}.`,
    );
  }
  const value =
    input.field === "account"
      ? accountsOf(credential)[0]
      : input.field === "password"
        ? credential.password
        : credential.otpSecret || credential.otpUrl
          ? yield* dcli(["password", `id=${credential.id}`, "-f", "otp", "-o", "console"])
          : undefined;
  if (!value) {
    return yield* fail(`The Dashlane login for ${input.site} has no ${input.field} saved.`);
  }
  return value;
});
