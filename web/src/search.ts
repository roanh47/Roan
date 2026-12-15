/**
 * Searching conversations: titles and what was said, archived chats
 * included. A hit carries everything the rail needs to show and jump —
 * how many matches, a snippet around the first one, and the chain seq of
 * the message it was found in, so selecting the hit can open the chat
 * scrolled to that message instead of merely opening it.
 *
 * Pure fold over the chain, like the rest of the conversation view.
 */

import type { ChainEvent, SessionSummary } from "./chain.js";
import { textAttachmentsOf } from "../../src/chain/attachments.js";

export interface SearchHit {
  readonly sessionId: string;
  readonly title: string;
  readonly archived: boolean;
  /** Occurrences of the query across the title and the messages. */
  readonly matchCount: number;
  /** Text around the first match, whitespace collapsed, ellipses marked. */
  readonly snippet: string;
  /** Seq of the first matching message, or null when only the title hit. */
  readonly targetSeq: number | null;
}

interface Segment {
  readonly seq: number;
  readonly text: string;
}

/** Non-overlapping occurrences, both sides already lowercased. */
export function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    count += 1;
    at = haystack.indexOf(needle, at + needle.length);
  }
  return count;
}

/** The match with a little of its surroundings, on one line. */
export function makeSnippet(text: string, query: string, radius = 48): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(query.trim().toLowerCase());
  if (at === -1) return flat.length > radius * 2 ? `${flat.slice(0, radius * 2)}…` : flat;
  const start = Math.max(0, at - radius);
  const end = Math.min(flat.length, at + query.trim().length + radius);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/** The searchable words of one event, or null when it carries none. */
function segmentsOf(event: ChainEvent): Segment[] {
  const data = event.data as { text?: unknown; typed?: unknown; message?: unknown } | null;
  if (event.type === "message") {
    const words =
      typeof data?.typed === "string"
        ? data.typed
        : typeof data?.text === "string"
          ? data.text
          : "";
    const segments: Segment[] = words.length > 0 ? [{ seq: event.seq, text: words }] : [];
    // An attached file is part of the conversation: its name and content
    // are searchable, and a hit jumps to the message that carried it.
    for (const attachment of textAttachmentsOf(event.data)) {
      segments.push({ seq: event.seq, text: `${attachment.name}: ${attachment.content}` });
    }
    return segments;
  }
  if (event.type === "assistant" && typeof data?.text === "string") {
    return [{ seq: event.seq, text: data.text }];
  }
  if (event.type === "error" && typeof data?.message === "string") {
    return [{ seq: event.seq, text: data.message }];
  }
  return [];
}

export function searchSessions(
  events: readonly ChainEvent[],
  sessions: readonly SessionSummary[],
  archivedSessions: readonly SessionSummary[],
  query: string,
): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [];
  const listed = new Map<string, { session: SessionSummary; archived: boolean }>();
  for (const session of sessions) listed.set(session.id, { session, archived: false });
  for (const session of archivedSessions) {
    if (!listed.has(session.id)) listed.set(session.id, { session, archived: true });
  }
  // Messages from before sessions existed belong to the oldest one,
  // the same rule the transcript scopes by.
  const firstSession = sessions[0]?.id ?? archivedSessions[0]?.id;

  const bySession = new Map<string, Segment[]>();
  for (const event of events) {
    const data = event.data as { session?: unknown } | null;
    const owner = typeof data?.session === "string" ? data.session : firstSession;
    if (owner === undefined || !listed.has(owner)) continue;
    const segments = segmentsOf(event);
    if (segments.length === 0) continue;
    const kept = bySession.get(owner) ?? [];
    kept.push(...segments);
    bySession.set(owner, kept);
  }

  const hits: (SearchHit & { lastMatchSeq: number })[] = [];
  for (const { session, archived } of listed.values()) {
    let matchCount = countOccurrences(session.title.toLowerCase(), needle);
    let snippet: string | null = null;
    let targetSeq: number | null = null;
    let lastMatchSeq = -1;
    for (const segment of bySession.get(session.id) ?? []) {
      const found = countOccurrences(segment.text.toLowerCase(), needle);
      if (found === 0) continue;
      matchCount += found;
      lastMatchSeq = segment.seq;
      if (snippet === null) {
        snippet = makeSnippet(segment.text, needle);
        targetSeq = segment.seq;
      }
    }
    if (matchCount === 0) continue;
    hits.push({
      sessionId: session.id,
      title: session.title,
      archived,
      matchCount,
      snippet: snippet ?? makeSnippet(session.title, needle),
      targetSeq,
      lastMatchSeq,
    });
  }
  // The conversation where it was said most recently first; a title-only
  // hit has no message to rank by and goes last.
  hits.sort((a, b) => b.lastMatchSeq - a.lastMatchSeq);
  return hits.map(({ lastMatchSeq: _last, ...hit }) => hit);
}

/**
 * Which drawn row a jump target lands on: the row with that seq, or the
 * last row before it (streamed assistant fragments merge into one row
 * whose seq is the first fragment's). -1 when the target predates them all.
 */
export function targetRowIndex(rowSeqs: readonly number[], targetSeq: number): number {
  let index = -1;
  for (let at = 0; at < rowSeqs.length; at += 1) {
    const seq = rowSeqs[at];
    if (seq === undefined || seq > targetSeq) break;
    index = at;
    if (seq === targetSeq) break;
  }
  return index;
}

/**
 * How wide the transcript window must grow for the target row to be drawn
 * with a few rows of context above it; never shrinks the current window.
 */
export function jumpWindowSize(
  rowCount: number,
  targetIndex: number,
  currentSize: number,
  context = 3,
): number {
  if (targetIndex < 0) return currentSize;
  const needed = rowCount - Math.max(0, targetIndex - context);
  return Math.max(currentSize, needed);
}
