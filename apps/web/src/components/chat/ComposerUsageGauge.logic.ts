import type {
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { remainingPercent, windowLimitsModel } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

import { nextPoolReset, resolveThreadDetailsLimits } from "./ThreadDetailsUsage.logic";

/** Where a limit draws in the glyph: half of the inner ring, the whole ring, or the outer arc. */
export type UsageGaugeSlot = "left" | "right" | "ring" | "outer";

export interface UsageGaugeRow {
  readonly id: string;
  readonly label: string;
  /** Percent of the allowance left. */
  readonly left: number;
  /** The window whose reset refills this row next. */
  readonly resetWindow: ServerProviderUsageWindow | null;
  readonly slot: UsageGaugeSlot | null;
}

export interface UsageGauge {
  readonly rows: readonly UsageGaugeRow[];
  readonly resetCredits: number;
}

type GaugeWindow = Pick<ServerProviderUsageWindow, "id" | "kind" | "modelIds">;

function limitsModel(window: GaugeWindow, model: string | null): boolean {
  return window.modelIds
    ? model !== null && window.modelIds.includes(model)
    : windowLimitsModel(window, model);
}

/**
 * Shared allowances fill the inner ring, session then weekly first. A model's own pool takes the
 * outer arc: the selected model's when it has one, so the glyph keeps its shape across models.
 */
export function assignUsageGaugeSlots(
  windows: readonly GaugeWindow[],
  model: string | null,
): ReadonlyMap<string, UsageGaugeSlot> {
  const scoped = windows.filter((window) => !limitsModel(window, null));
  // With nothing shared, the scoped pools are all there is, so they take the ring.
  const onlyScoped = scoped.length === windows.length;
  const shared = onlyScoped ? windows : windows.filter((window) => limitsModel(window, null));
  const preferred = (["session", "weekly"] as const).flatMap(
    (kind) => shared.find((window) => window.kind === kind) ?? [],
  );
  const inner = [...preferred, ...shared.filter((window) => !preferred.includes(window))].slice(
    0,
    2,
  );
  const outer = onlyScoped
    ? undefined
    : (scoped.find((window) => limitsModel(window, model)) ?? scoped[0]);
  const slots = new Map<string, UsageGaugeSlot>();
  const [first, second] = inner;
  if (first) slots.set(first.id, second ? "left" : "ring");
  if (second) slots.set(second.id, "right");
  if (outer) slots.set(outer.id, "outer");
  return slots;
}

export function resolveUsageGauge(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): UsageGauge | null {
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  if (!resolved) return null;
  if (resolved.kind === "pool") {
    const slots = assignUsageGaugeSlots(resolved.windows, model);
    return {
      rows: resolved.windows.map((window) => ({
        id: window.id,
        label: window.label,
        left: window.remainingPercent,
        resetWindow: nextPoolReset(window, now)?.member.window ?? null,
        slot: slots.get(window.id) ?? null,
      })),
      resetCredits: 0,
    };
  }
  if (limitsNotice(resolved.limits) !== null) return null;
  const slots = assignUsageGaugeSlots(resolved.limits.windows, model);
  return {
    rows: resolved.limits.windows.map((window) => ({
      id: window.id,
      label: window.label,
      left: remainingPercent(window),
      resetWindow: window,
      slot: slots.get(window.id) ?? null,
    })),
    resetCredits: resolved.limits.resetCredits?.availableCount ?? 0,
  };
}
