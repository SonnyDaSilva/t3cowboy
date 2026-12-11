import { createVercelEnvironmentAtoms } from "@t3tools/client-runtime/state/vercel";

import { connectionAtomRuntime } from "../connection/runtime";

export const vercelEnvironment = createVercelEnvironmentAtoms(connectionAtomRuntime);
