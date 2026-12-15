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
  archivedSessions: readonly SessionSummary[] = [],
): readonly SessionSummary[] {
  if (activeSession === null || sessions.some((entry) => entry.id === activeSession)) {
    return sessions;
  }
  // An archived chat opened from search keeps its real title; only a
  // brand-new conversation the daemon has not named yet is synthesized.
  const archived = archivedSessions.find((entry) => entry.id === activeSession);
  return [...sessions, archived ?? { id: activeSession, title: "New chat", messages: 0 }];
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

export interface SessionTreeRow {
  readonly session: SessionSummary;
  readonly depth: number;
}

/**
 * The drawer as a tree: a branch sits under the conversation it branched
 * from, indented by depth. A branch whose parent is not listed (archived,
 * deleted) stands on its own; a cycle in malformed data cannot loop.
 */
export function sessionTree(sessions: readonly SessionSummary[]): SessionTreeRow[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const children = new Map<string, SessionSummary[]>();
  const roots: SessionSummary[] = [];
  for (const session of sessions) {
    const parent = session.branchOf?.session;
    if (parent !== undefined && parent !== session.id && byId.has(parent)) {
      const siblings = children.get(parent);
      if (siblings === undefined) children.set(parent, [session]);
      else siblings.push(session);
    } else {
      roots.push(session);
    }
  }
  const rows: SessionTreeRow[] = [];
  const seen = new Set<string>();
  // Iterative, not recursive: a malformed (or merely very deep) branch
  // chain must not overflow the stack, and the indent stops growing
  // where it stops meaning anything on a narrow drawer.
  const MAX_DEPTH = 20;
  const walk = (start: SessionSummary): void => {
    const stack: { session: SessionSummary; depth: number }[] = [{ session: start, depth: 0 }];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined || seen.has(current.session.id)) continue;
      seen.add(current.session.id);
      rows.push({ session: current.session, depth: Math.min(current.depth, MAX_DEPTH) });
      const kids = children.get(current.session.id) ?? [];
      for (let i = kids.length - 1; i >= 0; i--) {
        const child = kids[i];
        if (child !== undefined) stack.push({ session: child, depth: current.depth + 1 });
      }
    }
  };
  for (const root of roots) walk(root);
  // Anything a cycle kept from the roots still belongs in the drawer.
  for (const session of sessions) walk(session);
  return rows;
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
  // Approval cards are conversation-scoped too: a question asked in one chat
  // must not render (or be answerable) in another. Untagged legacy requests
  // belong to the oldest session, like untagged messages.
  const scoped = new Set([
    "message",
    "assistant",
    "reasoning",
    "error",
    "checkpoint",
    "compaction",
    "workspace",
    "approval_request",
    "tool_approval",
  ]);
  // A branch shows the past it inherited: its parent's events up to the
  // branch point, and that parent's own inherited past before them.
  const inherited = new Map<string, number>();
  const byId = new Map(sessions.map((session) => [session.id, session]));
  let cursor = byId.get(activeSession)?.branchOf;
  const guard = new Set<string>([activeSession]);
  while (cursor !== undefined && !guard.has(cursor.session)) {
    guard.add(cursor.session);
    inherited.set(cursor.session, Math.min(inherited.get(cursor.session) ?? cursor.seq, cursor.seq));
    cursor = byId.get(cursor.session)?.branchOf;
  }
  return events.filter((event) => {
    const data = event.data as { session?: unknown; id?: unknown } | null;
    if (event.type === "session") return data?.id === activeSession;
    if (!scoped.has(event.type)) return true;
    const owner = typeof data?.session === "string" ? data.session : firstSession;
    if (owner === activeSession) return true;
    const until = owner === undefined ? undefined : inherited.get(owner);
    return until !== undefined && event.seq <= until;
  });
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

/**
 * Approvals still waiting, per conversation. The card itself only renders in
 * its own session (see `visibleEvents`), so the rail needs this fold to mark
 * the other conversations instead of losing the question. An answer that
 * names its request closes that one; a legacy answer without a request id
 * closes every open card of its tool, mirroring the transcript. Untagged
 * legacy requests belong to the oldest session.
 */
export function pendingApprovalsBySession(
  events: readonly ChainEvent[],
  sessions: readonly SessionSummary[],
): Map<string, number> {
  const firstSession = sessions[0]?.id;
  const open = new Map<string, { session: string; tool: string }>();
  for (const event of events) {
    const data = event.data as {
      req?: unknown;
      tool?: unknown;
      session?: unknown;
      decision?: unknown;
    } | null;
    if (event.type === "approval_request") {
      const req = typeof data?.req === "string" ? data.req : event.id;
      const session = typeof data?.session === "string" ? data.session : firstSession;
      if (session === undefined) continue;
      open.set(req, { session, tool: typeof data?.tool === "string" ? data.tool : "" });
    } else if (event.type === "tool_approval") {
      if (data?.decision !== "allow" && data?.decision !== "once" && data?.decision !== "deny") {
        continue;
      }
      if (typeof data.req === "string") {
        open.delete(data.req);
      } else if (typeof data.tool === "string") {
        for (const [req, entry] of open) {
          if (entry.tool === data.tool) open.delete(req);
        }
      }
    }
  }
  const counts = new Map<string, number>();
  for (const entry of open.values()) {
    counts.set(entry.session, (counts.get(entry.session) ?? 0) + 1);
  }
  return counts;
}

/**
 * The prompts sent in this conversation, oldest first, for ArrowUp recall
 * in the composer. The words as typed (a slash command recalls as the
 * command, not its expansion), attachment-only placeholders left out, and
 * a prompt sent twice in a row recalled once. Folded from the chain like
 * everything else, so every device recalls the same list.
 */
export function sentPrompts(events: readonly ChainEvent[]): string[] {
  const prompts: string[] = [];
  for (const event of events) {
    if (event.type !== "message") continue;
    const data = event.data as { text?: unknown; typed?: unknown } | null;
    const text =
      typeof data?.typed === "string"
        ? data.typed
        : typeof data?.text === "string"
          ? data.text
          : "";
    const prompt = text.trim();
    if (prompt.length === 0 || prompt === "[image]" || prompt === "[attachment]") continue;
    if (prompts[prompts.length - 1] === prompt) continue;
    prompts.push(prompt);
  }
  return prompts.slice(-100);
}
