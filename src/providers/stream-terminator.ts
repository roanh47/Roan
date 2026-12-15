/**
 * How strictly a provider stream must end.
 *
 * Some OpenAI-compatible servers never send the terminator their protocol
 * promises — no `data: [DONE]`, no `finish_reason` — they just close the
 * body after the last chunk. Strict (the default, and the only behaviour
 * before this setting existed) treats a missing terminator as a truncated
 * answer: the partial text is refused, never stored as final. Lenient is
 * an opt-in per provider for a server the owner knows behaves that way:
 * a clean end of body is accepted as completion and the finish is
 * synthesised from what arrived.
 *
 * Lenient is not "ignore truncation". The boundary, applied the same way
 * by all three adapters:
 *
 * - a transport failure mid-stream (socket reset, body cut short against
 *   its declared length) is an interruption in both modes — the line
 *   reader throws before this module is ever asked;
 * - a tool call left half-written (no name, or arguments that are not a
 *   complete JSON object) fails in both modes: it must never run;
 * - a malformed payload that was carrying answer text or tool calls is
 *   lost content and fails in both modes; a malformed trailing payload
 *   that carried neither (the classic truncated finish chunk) is the
 *   malformation lenient exists to tolerate;
 * - a stream with no well-formed answer chunk at all fails in both
 *   modes: an empty body is a dead server, not an empty answer.
 *
 * What lenient cannot tell apart — and the owner opts into — is a clean
 * close after complete-looking chunks: a server that hung up politely
 * mid-sentence looks exactly like one that finished without a
 * terminator. That is the trade the toggle names.
 */

/** Strict refuses a missing terminator; lenient accepts a clean EOF. */
export type StreamTerminatorMode = "strict" | "lenient";

export function isStreamTerminatorMode(value: unknown): value is StreamTerminatorMode {
  return value === "strict" || value === "lenient";
}

/** Anything that is not exactly `"lenient"` is strict: opt-in, never inferred. */
export function parseStreamTerminatorMode(value: unknown): StreamTerminatorMode {
  return value === "lenient" ? "lenient" : "strict";
}

/** The facts one adapter collected by the time the body ended cleanly. */
export interface StreamEofFacts {
  /** The protocol's own terminator arrived (`[DONE]`, finish, stop). */
  readonly finished: boolean;
  /** At least one well-formed answer chunk arrived. */
  readonly sawChunk: boolean;
  /** A tool call was left without a name or with incomplete arguments. */
  readonly incompleteToolCall: boolean;
  /** A malformed payload carrying answer text or tool calls was dropped. */
  readonly lostPayload: boolean;
}

export type StreamEofVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly detail: string };

/**
 * Judges a clean end of body. `terminator` names what the protocol owed
 * ("[DONE] and no finish_reason", "message_stop", "finishReason") so the
 * strict error can point at the setting that would accept this server.
 */
export function judgeStreamEof(
  mode: StreamTerminatorMode,
  facts: StreamEofFacts,
  terminator: string,
): StreamEofVerdict {
  if (facts.finished) return { ok: true };
  if (facts.incompleteToolCall) {
    return { ok: false, detail: "a tool call was cut off before its arguments were complete" };
  }
  if (facts.lostPayload) {
    return { ok: false, detail: "a malformed chunk carrying answer text was dropped" };
  }
  if (!facts.sawChunk) {
    return { ok: false, detail: `no answer chunk arrived and no ${terminator} arrived` };
  }
  if (mode === "lenient") return { ok: true };
  return {
    ok: false,
    detail:
      `no ${terminator} arrived; if this provider never sends a stream terminator, ` +
      'turn on "Lenient stream ending" for it under Models & keys',
  };
}

/**
 * Whether a tool call's accumulated arguments are complete: empty means
 * a zero-argument call, anything else must parse as a JSON object.
 */
export function toolArgumentsComplete(raw: string): boolean {
  if (raw.trim() === "") return true;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}
