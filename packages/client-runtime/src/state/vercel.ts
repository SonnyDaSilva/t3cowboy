import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createVercelEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    deployments: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:vercel:deployments",
      tag: WS_METHODS.subscribeVercelDeployments,
      // The server polls Vercel only while this is subscribed.
      idleTtlMs: 0,
    }),
    listProjects: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:vercel:list-projects",
      tag: WS_METHODS.vercelListProjects,
    }),
  };
}
