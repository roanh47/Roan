/**
 * Prompt history in the composer: ArrowUp recalls what was sent in this
 * conversation, ArrowDown walks back towards the draft you were writing.
 *
 * The state is two facts — where in the list you are (`null` when you are
 * not browsing it) and the draft that browsing interrupted, so walking
 * past the newest entry hands your own words back untouched. The list
 * itself comes from the chain (see `sentPrompts` in conversation.ts), so
 * it is the same on every device and survives a reload; only the browsing
 * position is runtime state.
 */

export interface HistoryNav {
  /** Index into the history being shown, or null when not browsing. */
  readonly index: number | null;
  /** The draft browsing interrupted, restored past the newest entry. */
  readonly saved: string;
}

export const HISTORY_IDLE: HistoryNav = { index: null, saved: "" };

export interface HistoryStep {
  readonly nav: HistoryNav;
  /** What the composer should show now. */
  readonly value: string;
}

/**
 * One ArrowUp (`-1`, older) or ArrowDown (`1`, newer). Returns null when
 * the key is not history's to take: no history to browse, or ArrowDown
 * while not browsing (the caret keeps its ordinary movement).
 */
export function historyStep(
  history: readonly string[],
  nav: HistoryNav,
  current: string,
  direction: -1 | 1,
): HistoryStep | null {
  if (history.length === 0) return null;
  const at =
    nav.index !== null && Number.isInteger(nav.index) && nav.index >= 0 && nav.index < history.length
      ? nav.index
      : null;
  if (direction === -1) {
    const index = at === null ? history.length - 1 : Math.max(0, at - 1);
    const value = history[index];
    if (value === undefined) return null;
    return {
      nav: { index, saved: at === null ? current : nav.saved },
      value,
    };
  }
  if (at === null) return null;
  if (at >= history.length - 1) {
    return { nav: HISTORY_IDLE, value: nav.saved };
  }
  const index = at + 1;
  const value = history[index];
  if (value === undefined) return null;
  return { nav: { index, saved: nav.saved }, value };
}
