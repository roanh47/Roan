import { normalizeUsage } from "../../src/usage.js";

/**
 * What Roan used, added up from the chain.
 *
 * Every finished turn records the tokens it cost on its `turn_end` event.
 * This folds those into the numbers a person asks for: today, the last
 * seven days, everything, and a line per day. Pure: events in, totals out.
 */

export interface UsageEventLike {
  readonly type: string;
  readonly ts: number;
  readonly data: unknown;
}

export interface Totals {
  readonly turns: number;
  readonly input: number;
  readonly output: number;
  /** Prompt-cache writes/reads across those turns; 0 when unreported. */
  readonly cacheCreation: number;
  readonly cacheRead: number;
  /** Sum of the turns that recorded a catalog price; unpriced turns add 0. */
  readonly costUsd: number;
}

export interface DayTotals extends Totals {
  /** Local calendar day, `YYYY-MM-DD`. */
  readonly day: string;
}

export interface UsageSummary {
  readonly today: Totals;
  readonly week: Totals;
  readonly all: Totals;
  /** Newest day first. */
  readonly days: readonly DayTotals[];
}

const NONE: Totals = { turns: 0, input: 0, output: 0, cacheCreation: 0, cacheRead: 0, costUsd: 0 };

function dayOf(ts: number): string {
  const date = new Date(ts);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function capped(value: number): number {
  return Number.isFinite(value) ? Math.min(value, Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
}

function add(
  total: Totals,
  usage: { input: number; output: number; cacheCreation?: number; cacheRead?: number },
  costUsd: number,
): Totals {
  return {
    turns: total.turns + 1,
    input: capped(total.input + usage.input),
    output: capped(total.output + usage.output),
    cacheCreation: capped(total.cacheCreation + (usage.cacheCreation ?? 0)),
    cacheRead: capped(total.cacheRead + (usage.cacheRead ?? 0)),
    costUsd: capped(Math.round((total.costUsd + costUsd) * 1e6) / 1e6),
  };
}

/** The price a turn recorded, or 0 when it recorded none. */
function costOf(data: unknown): number {
  if (typeof data !== "object" || data === null) return 0;
  const cost = (data as Record<string, unknown>)["costUsd"];
  return typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : 0;
}

export function summariseUsage(events: readonly UsageEventLike[], now: number = Date.now()): UsageSummary {
  const byDay = new Map<string, Totals>();
  let all = NONE;
  let week = NONE;
  const today = dayOf(now);
  const weekStart = now - 7 * 24 * 3_600_000;

  for (const event of events) {
    if (event.type !== "turn_end") continue;
    if (!Number.isFinite(event.ts) || event.ts < 0) continue;
    const usage = normalizeUsage(
      typeof event.data === "object" && event.data !== null ? (event.data as Record<string, unknown>)["usage"] : null,
    );
    if (usage === null) continue;
    const day = dayOf(event.ts);
    const cost = costOf(event.data);
    byDay.set(day, add(byDay.get(day) ?? NONE, usage, cost));
    all = add(all, usage, cost);
    if (event.ts >= weekStart) week = add(week, usage, cost);
  }

  const days = [...byDay.entries()]
    .map(([day, totals]) => ({ day, ...totals }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  return { today: byDay.get(today) ?? NONE, week, all, days };
}

/**
 * What one conversation cost: the same fold, filtered to this session.
 *
 * Older turns predate the session tag on `turn_end`; they are counted in the
 * chain totals but cannot be attributed here, so they are skipped rather than
 * guessed into whichever conversation happens to be open.
 */
export function usageForSession(events: readonly UsageEventLike[], session: string | null): Totals {
  if (session === null || session.length === 0) return NONE;
  let total = NONE;
  for (const event of events) {
    if (event.type !== "turn_end") continue;
    if (typeof event.data !== "object" || event.data === null) continue;
    const record = event.data as Record<string, unknown>;
    if (record["session"] !== session) continue;
    const usage = normalizeUsage(record["usage"]);
    if (usage === null) continue;
    total = add(total, usage, costOf(record));
  }
  return total;
}

/** 1234567 → "1.2M", 12345 → "12k", 950 → "950". */
export function compactNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${String(Math.round(value / 1000))}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}
