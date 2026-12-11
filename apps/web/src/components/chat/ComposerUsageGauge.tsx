import type {
  ProviderInstanceId,
  ServerProvider,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { part, plural, useGT, useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { providerClients } from "../settings/providerDriverMeta";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import { composerFloatingLayerProps } from "./composerEventScope";
import { resolveUsageGauge, type UsageGaugeSlot } from "./ComposerUsageGauge.logic";
import { limitTone } from "./ThreadDetailsUsage";
import { useComposerMenuState } from "./useComposerMenuState";

const VIEW_CENTER = 12;

/** Angles run clockwise from 12 o'clock. */
function arcPath(cx: number, radius: number, from: number, to: number, sweep: 0 | 1): string {
  const point = (degrees: number) => {
    const angle = (degrees * Math.PI) / 180;
    const x = cx + radius * Math.sin(angle);
    const y = VIEW_CENTER - radius * Math.cos(angle);
    return `${x.toFixed(2)} ${y.toFixed(2)}`;
  };
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  return `M${point(from)}A${radius} ${radius} 0 ${large} ${sweep} ${point(to)}`;
}

// Every arc starts at the bottom, so an allowance drains from the top as it is spent.
function gaugeArcs(cx: number): Record<UsageGaugeSlot, { d: string; width: number }> {
  return {
    left: { d: arcPath(cx, 6, 202, 338, 1), width: 2.6 },
    right: { d: arcPath(cx, 6, 158, 22, 0), width: 2.6 },
    ring: { d: arcPath(cx, 6, 192, 528, 1), width: 2.6 },
    outer: { d: arcPath(cx, 10.4, 166, 14, 0), width: 2 },
  };
}

const CENTERED_ARCS = gaugeArcs(VIEW_CENTER);
// The outer arc hangs off the right, so the ring shifts left to keep the glyph centered.
const OFFSET_ARCS = gaugeArcs(VIEW_CENTER - 2);
const SLOTS = ["left", "right", "ring", "outer"] as const;

type GaugeValues = Partial<Record<UsageGaugeSlot, number>>;

/**
 * Percent left per slot. With `focus`, only that slot is filled and the rest show their track:
 * the legend form. A null focus dims every slot.
 */
function UsageGaugeGlyph({
  values,
  focus,
  className,
}: {
  readonly values: GaugeValues;
  readonly focus?: UsageGaugeSlot | null;
  readonly className?: string;
}) {
  const arcs = values.outer === undefined ? CENTERED_ARCS : OFFSET_ARCS;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      aria-hidden="true"
      className={cn("shrink-0 overflow-visible text-current", className)}
    >
      {SLOTS.map((slot) => {
        const left = values[slot];
        if (left === undefined) return null;
        const { d, width } = arcs[slot];
        const dim = focus !== undefined && focus !== slot;
        const spent = left <= 0 && !dim;
        const tone = limitTone(left);
        return (
          <g key={slot} strokeWidth={width}>
            <path
              d={d}
              strokeOpacity={spent ? 0.65 : 0.18}
              className={spent ? "text-error" : undefined}
            />
            {dim || left <= 0 ? null : (
              <path
                d={d}
                pathLength={100}
                // A sliver shorter than the round caps would vanish.
                strokeDasharray={`${Math.max(left, 3)} 200`}
                className={
                  tone === "error" ? "text-error" : tone === "warning" ? "text-warning" : undefined
                }
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** The selected provider's usage limits as a small gauge; its rows open on hover. */
export function ComposerUsageGauge({
  providerInstanceId,
  model,
  providers,
  sources,
  size,
  hidden,
}: {
  readonly providerInstanceId: ProviderInstanceId;
  readonly model: string;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly size: ComposerControlSize;
  /** The controls are not on screen, so an open popup must close. */
  readonly hidden: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useComposerMenuState(hidden);
  const m = useMessages();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const gauge = resolveUsageGauge(providerInstanceId, model, providers, sources, now);
  if (!gauge) return null;

  const values: GaugeValues = {};
  for (const row of gauge.rows) {
    if (row.slot) values[row.slot] = row.left;
  }
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  const providerName =
    provider?.displayName?.trim() ||
    (provider ? (providerClients.get(provider.driver)?.label ?? String(provider.driver)) : null);
  const heading = [providerName, provider?.auth.label].filter(Boolean).join(" · ");
  const credits = gauge.resetCredits;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        openOnHover
        delay={150}
        closeDelay={100}
        render={
          <ComposerControl
            size={size}
            data-composer-usage-gauge
            aria-label={gt`Usage limits`}
            className="px-1 data-popup-open:bg-accent data-popup-open:text-foreground"
          />
        }
      >
        <UsageGaugeGlyph values={values} className={size === "xs" ? "size-4" : "size-4.5"} />
      </PopoverTrigger>
      <PopoverPopup
        {...composerFloatingLayerProps}
        side="top"
        align="center"
        sideOffset={8}
        padding="none"
        width="sm"
      >
        <div className="flex flex-col p-1.5 text-xs">
          {heading ? (
            <div className="truncate px-2 pt-1 pb-1.5 text-muted-foreground">{heading}</div>
          ) : null}
          {gauge.rows.map((row) => {
            const tone = limitTone(row.left);
            const resets = row.resetWindow ? formatResetsIn(row.resetWindow, now, m) : null;
            return (
              <div
                key={row.id}
                className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 px-2 py-1.5"
              >
                <UsageGaugeGlyph values={values} focus={row.slot} className="size-5" />
                <div className="min-w-0">
                  <div className="truncate font-medium text-foreground">{row.label}</div>
                  {resets ? (
                    <div className="truncate text-muted-foreground first-letter:uppercase">
                      {resets}
                    </div>
                  ) : null}
                </div>
                <span
                  className={cn(
                    "font-medium tabular-nums",
                    tone === "error"
                      ? "text-error-foreground"
                      : tone === "warning"
                        ? "text-warning-foreground"
                        : "text-foreground/80",
                  )}
                >
                  {gt`${{ left: row.left }}% left`}
                </span>
              </div>
            );
          })}
          <div className="mt-1 flex items-center justify-between gap-3 border-t border-border/70 px-2 pt-2 pb-1 text-muted-foreground">
            <span className="truncate">
              {credits > 0
                ? gt`${plural(
                    { count: credits },
                    {
                      one: part`${{ count: credits }} reset credit banked`,
                      other: part`${{ count: credits }} reset credits banked`,
                    },
                  )}`
                : null}
            </span>
            {/* Usage opens over the chat, so a pinned popup must not stay above it. */}
            <PopoverClose
              nativeButton={false}
              render={
                <Link
                  to="/usage"
                  className="shrink-0 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            >
              {gt`Open usage`}
            </PopoverClose>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
