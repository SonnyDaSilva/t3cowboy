import { DesktopQuickAskBounds, DesktopQuickAskLayout } from "@t3tools/contracts";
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

export const setQuickAskLayout = makeIpcMethod({
  channel: IpcChannels.SET_QUICK_ASK_LAYOUT_CHANNEL,
  payload: DesktopQuickAskLayout,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.quickAsk.setLayout")(function* (layout) {
    yield* (yield* DesktopQuickAsk.DesktopQuickAsk).setLayout(layout);
  }),
});

export const resizeQuickAsk = makeIpcMethod({
  channel: IpcChannels.RESIZE_QUICK_ASK_CHANNEL,
  payload: DesktopQuickAskBounds,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.quickAsk.resize")(function* (bounds) {
    yield* (yield* DesktopQuickAsk.DesktopQuickAsk).resize(bounds);
  }),
});
