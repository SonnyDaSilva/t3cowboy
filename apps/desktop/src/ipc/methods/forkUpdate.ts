import { DesktopForkUpdateStateSchema } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopForkUpdate from "../../app/DesktopForkUpdate.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const getForkUpdateState = makeIpcMethod({
  channel: IpcChannels.FORK_UPDATE_GET_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopForkUpdateStateSchema,
  handler: Effect.fn("desktop.ipc.forkUpdate.getState")(function* () {
    return yield* (yield* DesktopForkUpdate.DesktopForkUpdate).state;
  }),
});

export const buildForkUpdate = makeIpcMethod({
  channel: IpcChannels.FORK_UPDATE_BUILD_CHANNEL,
  payload: Schema.Void,
  result: DesktopForkUpdateStateSchema,
  handler: Effect.fn("desktop.ipc.forkUpdate.build")(function* () {
    return yield* (yield* DesktopForkUpdate.DesktopForkUpdate).build;
  }),
});

export const installForkUpdate = makeIpcMethod({
  channel: IpcChannels.FORK_UPDATE_INSTALL_CHANNEL,
  payload: Schema.Void,
  result: DesktopForkUpdateStateSchema,
  handler: Effect.fn("desktop.ipc.forkUpdate.install")(function* () {
    return yield* (yield* DesktopForkUpdate.DesktopForkUpdate).install;
  }),
});
