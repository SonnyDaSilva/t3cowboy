import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { VercelPinnedProject } from "./settings.ts";

/** Queued and initializing deployments count as building; a blocked one counts as canceled. */
export const VercelDeploymentState = Schema.Literals(["building", "ready", "failed", "canceled"]);
export type VercelDeploymentState = typeof VercelDeploymentState.Type;

export const VercelDeployment = Schema.Struct({
  id: TrimmedNonEmptyString,
  state: VercelDeploymentState,
  branch: Schema.NullOr(Schema.String),
  /** Epoch milliseconds. */
  createdAt: Schema.Number,
  /** The deployment's page on vercel.com. */
  url: Schema.NullOr(Schema.String),
});
export type VercelDeployment = typeof VercelDeployment.Type;

export const VercelProjectDeployment = Schema.Struct({
  projectId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  /** The project's newest deployment; null until one has been read. */
  deployment: Schema.NullOr(VercelDeployment),
});
export type VercelProjectDeployment = typeof VercelProjectDeployment.Type;

export const VercelDeploymentsSnapshot = Schema.Struct({
  projects: Schema.Array(VercelProjectDeployment),
  /** Vercel refused the saved token, so the projects above are not current. */
  tokenRejected: Schema.Boolean,
});
export type VercelDeploymentsSnapshot = typeof VercelDeploymentsSnapshot.Type;

export const VercelListProjectsInput = Schema.Struct({
  /** A token being tried before it is saved; without one the saved token is used. */
  token: Schema.optional(Schema.String),
});
export type VercelListProjectsInput = typeof VercelListProjectsInput.Type;

export const VercelProjectList = Schema.Array(VercelPinnedProject);
export type VercelProjectList = typeof VercelProjectList.Type;

export class VercelError extends Schema.TaggedError<VercelError>()("VercelError", {
  reason: Schema.Literals(["noToken", "tokenRejected", "unavailable"]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "noToken":
        return "No Vercel token is saved.";
      case "tokenRejected":
        return "Vercel refused the token.";
      case "unavailable":
        return "Could not reach Vercel.";
    }
  }
}
