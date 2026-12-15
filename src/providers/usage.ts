/**
 * Pricing one turn's tokens.
 *
 * Accounting itself is the chain: every `turn_end` event carries the turn's
 * usage and its catalog cost (see turn-runner.ts), and the Usage screen folds
 * those events, so totals are the same on every device and survive restarts.
 * The in-memory per-chain totals that used to live here (`recordUsage` and
 * friends) were a second, unsynced ledger nobody read; they were deleted
 * rather than wired, because wiring them would double-count against the
 * chain. What remains is the pure pricing both sides share.
 */
import { findModel } from "./lookup.js";

/** Non-finite or negative counts would poison a price, so they count as zero. */
function safeCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Rounds to 6 decimals and normalises negative zero. */
function roundUsd(value: number): number {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
}

/** Token counts of one turn, as the turn runner records them. */
export interface TurnTokens {
  readonly input: number;
  readonly output: number;
  /** Prompt-cache writes/reads, when the provider reported them. */
  readonly cacheCreation?: number;
  readonly cacheRead?: number;
}

/**
 * Cache pricing relative to the input rate, for providers that bill it
 * that way (Anthropic: a five-minute cache write costs 1.25x the input
 * rate, a cache read 0.1x). The catalog carries no separate cache prices,
 * so the multipliers are the estimate; a provider that prices cache
 * differently is approximated, never silently free.
 */
export const CACHE_WRITE_MULTIPLIER = 1.25;
export const CACHE_READ_MULTIPLIER = 0.1;

/**
 * Estimated USD cost of one turn at catalog prices (USD per million tokens),
 * rounded to 6 decimals — or `null` when either price is unknown. An unknown
 * price is not a free turn, so it must not render as $0.
 */
export function turnCostUsd(
  tokens: TurnTokens,
  pricing: { readonly inputCost?: number; readonly outputCost?: number } | undefined,
): number | null {
  if (pricing === undefined) return null;
  const { inputCost, outputCost } = pricing;
  if (
    typeof inputCost !== "number" || !Number.isFinite(inputCost) || inputCost < 0 ||
    typeof outputCost !== "number" || !Number.isFinite(outputCost) || outputCost < 0
  ) {
    return null;
  }
  const inputUsd = (safeCount(tokens.input) / 1_000_000) * inputCost;
  const cacheWriteUsd =
    (safeCount(tokens.cacheCreation ?? 0) / 1_000_000) * inputCost * CACHE_WRITE_MULTIPLIER;
  const cacheReadUsd =
    (safeCount(tokens.cacheRead ?? 0) / 1_000_000) * inputCost * CACHE_READ_MULTIPLIER;
  const outputUsd = (safeCount(tokens.output) / 1_000_000) * outputCost;
  return roundUsd(inputUsd + cacheWriteUsd + cacheReadUsd + outputUsd);
}

/**
 * `turnCostUsd` priced from the catalog entry for `providerId`/`model`.
 * `null` when the provider or model is not catalogued (a local server, a
 * custom URL) or the entry carries no prices.
 */
export function catalogCostUsd(
  providerId: string | undefined,
  model: string,
  tokens: TurnTokens,
): number | null {
  if (providerId === undefined || providerId === "") return null;
  return turnCostUsd(tokens, findModel(providerId, model));
}
