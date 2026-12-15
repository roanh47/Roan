/**
 * Model-picker memory: favorites the owner starred and the models picked
 * most recently. Both are synced settings (rule 9) — star a model on the
 * phone and it is starred on the PC — so they live in the config next to
 * the model itself, as provider+model pairs: a model id alone means
 * nothing, the same id on two providers is two different models.
 */

export interface ModelRef {
  readonly provider: string;
  readonly model: string;
}

/** How many recent picks the picker remembers. */
export const RECENT_MODELS_CAP = 8;
/** Favorites are the owner's list; the cap only stops a runaway config. */
export const FAVORITE_MODELS_CAP = 100;

function isModelRef(value: unknown): value is ModelRef {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry["provider"] === "string" &&
    entry["provider"].trim().length > 0 &&
    typeof entry["model"] === "string" &&
    entry["model"].trim().length > 0
  );
}

function sameRef(a: ModelRef, b: ModelRef): boolean {
  return a.provider === b.provider && a.model === b.model;
}

/**
 * A hand-edited config may hold anything: malformed entries and duplicates
 * are dropped, order is kept (recents are newest first), and the list is
 * capped so a bloated file cannot grow the picker without bound.
 */
export function parseModelRefs(raw: unknown, cap: number): ModelRef[] {
  if (!Array.isArray(raw)) return [];
  const refs: ModelRef[] = [];
  for (const entry of raw) {
    if (!isModelRef(entry)) continue;
    const ref: ModelRef = { provider: entry.provider.trim(), model: entry.model.trim() };
    if (refs.some((kept) => sameRef(kept, ref))) continue;
    refs.push(ref);
    if (refs.length >= cap) break;
  }
  return refs;
}

/** Star or unstar one model; starring keeps the owner's order, newest last. */
export function withFavorite(
  favorites: readonly ModelRef[],
  ref: ModelRef,
  on: boolean,
): ModelRef[] {
  const kept = favorites.filter((entry) => !sameRef(entry, ref));
  if (!on) return kept;
  return [...kept, ref].slice(-FAVORITE_MODELS_CAP);
}

/** Record a pick: the model moves to the front, the tail falls off. */
export function withRecent(recents: readonly ModelRef[], ref: ModelRef): ModelRef[] {
  return [ref, ...recents.filter((entry) => !sameRef(entry, ref))].slice(0, RECENT_MODELS_CAP);
}
