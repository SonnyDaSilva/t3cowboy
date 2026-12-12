import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopQuickAsk from "../../quickAsk/DesktopQuickAsk.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const hideQuickAsk = makeIpcMethod({
  channel: IpcChannels.HIDE_QUICK_ASK_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.quickAsk.hide")(function* () {
    yield* (yield* DesktopQuickAsk.DesktopQuickAsk).hide;
  }),
});

export const setQuickAskHeight = makeIpcMethod({
  channel: IpcChannels.SET_QUICK_ASK_HEIGHT_CHANNEL,
  payload: Schema.Finite,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.quickAsk.setHeight")(function* (height) {
    yield* (yield* DesktopQuickAsk.DesktopQuickAsk).setHeight(height);
  }),
});
