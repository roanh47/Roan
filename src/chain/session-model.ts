/**
 * One conversation's model, when it is not the chain's default.
 *
 * The default model is a setting and travels with the config. Sometimes an
 * answer needs a different model just here — a cheap one for a small question,
 * a stronger one for one hard thread — and that choice belongs to the
 * conversation, not to the whole machine. It travels as a `session_model`
 * event like every other conversation fact: newest event wins, and the fold is
 * a pure function of the chain, so every device agrees.
 */

/** The shape the fold needs: a type and an opaque payload. */
export interface ModelEventLike {
  readonly type: string;
  readonly data: unknown;
}

/** Event type for a per-conversation model choice. Must be a known type. */
export const SESSION_MODEL_EVENT = "session_model";

/**
 * The newest model picked for `session`, or null when it uses the default.
 *
 * A malformed payload is skipped rather than clearing an earlier choice: a
 * typo from a future client must not silently change which model answers.
 */
export function conversationModel(events: readonly ModelEventLike[], session: string | null): string | null {
  if (session === null || session.length === 0) return null;
  let found: string | null = null;
  for (const event of events) {
    if (event.type !== SESSION_MODEL_EVENT) continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) continue;
    const record = data as Record<string, unknown>;
    if (record["session"] !== session) continue;
    const model = record["model"];
    if (typeof model !== "string" || model.trim().length === 0) continue;
    found = model.trim();
  }
  return found;
}

/** The model a turn in `session` should ask: the conversation's, else the default. */
export function modelForSession(
  events: readonly ModelEventLike[],
  session: string | null,
  fallback: string,
): string {
  return conversationModel(events, session) ?? fallback;
}
