import type { ChainEvent, SessionSummary } from "./chain.js";

/**
 * The conversation as the app shows it: which events belong to the open
 * session, what its plan-mode switch and side-question answer are, and the
 * search text per session. Pure folds over the chain, no state.
 */

/**
 * The daemon names a new conversation in its next state frame, a moment after
 * it hands the id back. Until then that id is the only fact here — and the rail
 * still needs a row to mark active, or "New chat" would look like nothing
 * happened. The synthesized row is replaced by the daemon's own summary as soon
 * as it arrives.
 */
export function sessionsWithActive(
  sessions: readonly SessionSummary[],
  activeSession: string | null,
): readonly SessionSummary[] {
  if (activeSession === null || sessions.some((entry) => entry.id === activeSession)) {
    return sessions;
  }
  return [...sessions, { id: activeSession, title: "New chat", messages: 0 }];
}

/** Plan mode is per conversation; the newest plan_mode event for this one wins. */
export function planModeFor(events: readonly ChainEvent[], activeSession: string | null): boolean {
  for (const event of [...events].reverse()) {
    if (event.type !== "plan_mode") continue;
    const data = event.data as { session?: unknown; enabled?: unknown } | null;
    if (data?.session !== activeSession) continue;
    return data.enabled === true;
  }
  return false;
}

/** Only one conversation is on screen; the rest of the chain stays where it is. */
export function visibleEvents(
  events: readonly ChainEvent[],
  activeSession: string | null,
  sessions: readonly SessionSummary[],
): readonly ChainEvent[] {
  if (activeSession === null) return events;
  // Messages from before sessions existed belong to the oldest one, not to
  // everything: otherwise every new conversation shows the whole chain.
  const firstSession = sessions[0]?.id;
  const scoped = new Set(["message", "assistant", "reasoning", "error", "checkpoint", "workspace"]);
  return events.filter((event) => {
    const data = event.data as { session?: unknown; id?: unknown } | null;
    if (event.type === "session") return data?.id === activeSession;
    if (!scoped.has(event.type)) return true;
    const owner = typeof data?.session === "string" ? data.session : firstSession;
    return owner === activeSession;
  });
}

/** Search also finds what was said, not just what a chat is called. */
export function sessionTextBySession(
  events: readonly ChainEvent[],
  sessions: readonly SessionSummary[],
): Map<string, string> {
  const blob = new Map<string, string>();
  const firstSession = sessions[0]?.id ?? "";
  for (const event of events) {
    const data = event.data as { session?: unknown; text?: unknown } | null;
    if (data === null || typeof data.text !== "string") continue;
    const owner = typeof data.session === "string" ? data.session : firstSession;
    if (owner.length === 0) continue;
    blob.set(owner, (blob.get(owner) ?? "") + " " + data.text.toLowerCase());
  }
  return blob;
}

export interface SideAnswer {
  text: string;
  done: boolean;
}

/** The answer to a `/btw` question: the newest assistant event in its own session. */
export function sideAnswerFor(
  events: readonly ChainEvent[],
  side: { session: string; question: string } | null,
): SideAnswer {
  if (side === null) return { text: "", done: false };
  const scoped = events.filter(
    (event) => (event.data as { session?: unknown } | null)?.session === side.session,
  );
  const assistant = [...scoped].reverse().find((event) => event.type === "assistant");
  if (assistant === undefined) return { text: "", done: false };
  const text = (assistant.data as { text?: unknown }).text;
  return { text: typeof text === "string" ? text : "", done: true };
}
