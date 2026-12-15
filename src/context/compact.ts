import type { PlainMessage } from "./condense.js";

/**
 * Manual compaction and the context meter: the arithmetic behind /compact.
 *
 * Automatic condensing (condense.ts) keeps a long conversation affordable
 * without being asked. Manual compaction is the owner saying "summarise
 * this now": the older part is summarised once, the summary is stored as a
 * `compaction` chain event so every device folds the same cut, and later
 * turns send summary + recent messages instead of the whole history. The
 * conversation itself is never rewritten — the events stay, only what
 * rides in the request changes.
 *
 * Token counts here are estimates (four characters per token, the usual
 * rough ratio) and are labelled as such wherever they are shown. The one
 * measured number is the last turn's reported usage, which the meter
 * prefers when it exists.
 */

/** Recent messages a manual compaction always keeps whole. */
export const COMPACT_KEEP_RECENT = 8;

/** Fewer older messages than this is not worth a summary. */
export const COMPACT_MIN_OLDER = 2;

/** Rough token estimate: four characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateMessagesTokens(messages: readonly PlainMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
}

export interface CompactionPlan {
  /** Messages the summary will replace, oldest first. */
  readonly older: PlainMessage[];
  /** Messages kept whole. */
  readonly recent: PlainMessage[];
  /** How many of the conversation's messages the new summary covers. */
  readonly covers: number;
  /** Estimated tokens of what rides in the request today. */
  readonly tokensBefore: number;
}

/**
 * Where a manual compaction cuts. `alreadyCovered` is how many messages a
 * previous compaction's summary already replaces; those are not summarised
 * again from scratch — the previous summary is folded into the new one by
 * the caller, so `older` is only the newly covered stretch.
 *
 * Returns null when there is nothing worth summarising.
 */
export function planCompaction(
  messages: readonly PlainMessage[],
  alreadyCovered: number,
  previousSummary: string | null,
): CompactionPlan | null {
  const covered = Math.max(0, Math.min(alreadyCovered, messages.length));
  const uncovered = messages.slice(covered);
  // Normally the recent tail stays whole, so a conversation no longer than
  // the tail has nothing to gain. A short but token-heavy one (a few huge
  // pastes) is the exception: keep the last exchange, summarise the rest.
  const heavy = estimateMessagesTokens(uncovered) > 8_000 && uncovered.length >= 4;
  const keep = heavy && uncovered.length <= COMPACT_KEEP_RECENT ? 2 : COMPACT_KEEP_RECENT;
  if (uncovered.length - keep < COMPACT_MIN_OLDER) return null;
  const older = uncovered.slice(0, uncovered.length - keep);
  const recent = uncovered.slice(uncovered.length - keep);
  const tokensBefore =
    (previousSummary !== null ? estimateTokens(previousSummary) : 0) +
    estimateMessagesTokens(uncovered);
  return { older, recent, covers: covered + older.length, tokensBefore };
}

/** Estimated tokens after: the new summary plus the messages kept whole. */
export function tokensAfterCompaction(summary: string, recent: readonly PlainMessage[]): number {
  return estimateTokens(summary) + estimateMessagesTokens(recent);
}

export interface ContextMeter {
  /** Tokens the prompt is using, measured or estimated. */
  readonly usedTokens: number;
  /** The model's context window from the catalog, or null when unknown. */
  readonly windowTokens: number | null;
  /** used/window as a percentage, or null when the window is unknown. */
  readonly percent: number | null;
  /** True when `usedTokens` is the char-ratio estimate, not a measurement. */
  readonly estimated: boolean;
}

/**
 * How full the context is. The last turn's reported prompt size (uncached
 * input + cache writes + cache reads) is the measurement; before any turn
 * has reported usage, the estimate is the summary (when compacted) plus
 * the messages that would ride along. The window comes from the catalog;
 * an uncatalogued model gets counts without a percentage, never a guess.
 */
export function contextMeter(input: {
  readonly messages: readonly PlainMessage[];
  readonly summary: string | null;
  readonly covers: number;
  readonly latestPromptTokens: number | null;
  readonly windowTokens: number | null;
}): ContextMeter {
  const measured =
    input.latestPromptTokens !== null &&
    Number.isFinite(input.latestPromptTokens) &&
    input.latestPromptTokens > 0;
  const usedTokens = measured
    ? Math.round(input.latestPromptTokens as number)
    : (input.summary !== null ? estimateTokens(input.summary) : 0) +
      estimateMessagesTokens(input.messages.slice(Math.max(0, input.covers)));
  const windowTokens =
    input.windowTokens !== null && Number.isFinite(input.windowTokens) && input.windowTokens > 0
      ? input.windowTokens
      : null;
  return {
    usedTokens,
    windowTokens,
    percent: windowTokens === null ? null : Math.min(999, Math.round((usedTokens / windowTokens) * 100)),
    estimated: !measured,
  };
}
