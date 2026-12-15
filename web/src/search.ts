/**
 * Searching conversations: titles and what was said, archived chats
 * included. A hit carries everything the rail needs to show and jump —
 * how many matches, a snippet around the first one, and the chain seq of
 * the message it was found in, so selecting the hit can open the chat
 * scrolled to that message instead of merely opening it.
 *
 * Pure fold over the chain, like the rest of the conversation view —
 * with an incremental index (`SessionSearchIndex`) so a keystroke does
 * not re-lowercase every message: segments are extracted and tokenised
 * once, appended events are indexed as they arrive, and a one-word
 * query is answered from token postings. Phrases fall back to scanning
 * the cached lowercase text. `searchSessions` is the one-shot form.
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
  /** Session the event names, or null for the pre-session oldest rule. */
  readonly owner: string | null;
  readonly text: string;
  readonly lower: string;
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
function segmentsOf(event: ChainEvent): { seq: number; owner: string | null; text: string }[] {
  const data = event.data as { text?: unknown; typed?: unknown; message?: unknown; session?: unknown } | null;
  const owner = typeof data?.session === "string" ? data.session : null;
  if (event.type === "message") {
    const words =
      typeof data?.typed === "string"
        ? data.typed
        : typeof data?.text === "string"
          ? data.text
          : "";
    const segments = words.length > 0 ? [{ seq: event.seq, owner, text: words }] : [];
    // An attached file is part of the conversation: its name and content
    // are searchable, and a hit jumps to the message that carried it.
    for (const attachment of textAttachmentsOf(event.data)) {
      segments.push({ seq: event.seq, owner, text: `${attachment.name}: ${attachment.content}` });
    }
    return segments;
  }
  if (event.type === "assistant" && typeof data?.text === "string") {
    return [{ seq: event.seq, owner, text: data.text }];
  }
  if (event.type === "error" && typeof data?.message === "string") {
    return [{ seq: event.seq, owner, text: data.message }];
  }
  return [];
}

const TOKEN = /[\p{L}\p{N}]+/gu;
const ONE_TOKEN = /^[\p{L}\p{N}]+$/u;

/**
 * Incremental search index over the chain's searchable segments.
 *
 * `update` indexes only the events appended since the last call (the
 * chain is append-only; a different prefix rebuilds). `search` answers
 * from token postings for a one-word query and from the cached
 * lowercase segments otherwise, so neither path re-reads the chain.
 * Session listing (titles, archived, deleted) is read at query time,
 * so archiving or renaming never needs a reindex.
 */
export class SessionSearchIndex {
  /**
   * Tokenising pays off over many queries (the drawer), not one: the
   * one-shot `searchSessions` builds an untokenised index and scans the
   * cached lowercase segments, like the original fold did.
   */
  private readonly tokenised: boolean;
  private segments: Segment[] = [];
  /** Token -> [segment index, occurrences in that segment] pairs. */
  private postings = new Map<string, [number, number][]>();
  private indexedCount = 0;
  private firstId: string | null = null;
  private lastId: string | null = null;

  constructor(tokenised = true) {
    this.tokenised = tokenised;
  }

  /** How many segments are indexed; for tests and the bench. */
  get size(): number {
    return this.segments.length;
  }

  update(events: readonly ChainEvent[]): void {
    const prefixKept =
      events.length >= this.indexedCount &&
      (this.indexedCount === 0 ||
        (events[0]?.id === this.firstId &&
          events[this.indexedCount - 1]?.id === this.lastId));
    if (!prefixKept) {
      this.segments = [];
      this.postings = new Map();
      this.indexedCount = 0;
      this.firstId = null;
      this.lastId = null;
    }
    for (let i = this.indexedCount; i < events.length; i += 1) {
      const event = events[i];
      if (event !== undefined) this.add(event);
    }
    this.indexedCount = events.length;
    this.firstId = events[0]?.id ?? null;
    this.lastId = events[events.length - 1]?.id ?? null;
  }

  private add(event: ChainEvent): void {
    for (const raw of segmentsOf(event)) {
      const segment: Segment = { ...raw, lower: raw.text.toLowerCase() };
      const at = this.segments.length;
      this.segments.push(segment);
      if (!this.tokenised) continue;
      const counts = new Map<string, number>();
      for (const token of segment.lower.match(TOKEN) ?? []) {
        counts.set(token, (counts.get(token) ?? 0) + 1);
      }
      for (const [token, count] of counts) {
        const list = this.postings.get(token) ?? [];
        list.push([at, count]);
        this.postings.set(token, list);
      }
    }
  }

  /** Segment index -> occurrences of `needle`, only where it occurs. */
  private countsFor(needle: string): Map<number, number> {
    const counts = new Map<number, number>();
    if (this.tokenised && ONE_TOKEN.test(needle)) {
      // A separator-free needle can only occur inside one token, so the
      // vocabulary scan is exact, not an approximation.
      for (const [token, list] of this.postings) {
        if (!token.includes(needle)) continue;
        const perToken = countOccurrences(token, needle);
        for (const [at, inSegment] of list) {
          counts.set(at, (counts.get(at) ?? 0) + perToken * inSegment);
        }
      }
      return counts;
    }
    for (let at = 0; at < this.segments.length; at += 1) {
      const segment = this.segments[at];
      if (segment === undefined) continue;
      const found = countOccurrences(segment.lower, needle);
      if (found > 0) counts.set(at, found);
    }
    return counts;
  }

  search(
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

    interface Tally {
      matchCount: number;
      snippet: string | null;
      targetSeq: number | null;
      lastMatchSeq: number;
    }
    const tallies = new Map<string, Tally>();
    const counts = this.countsFor(needle);
    // Chain order, so the snippet is the first match like the scan was.
    // Postings and the scan both insert in segment order; only a needle
    // spanning several tokens can interleave, and only then sort.
    const keys = [...counts.keys()];
    let ordered = true;
    for (let i = 1; i < keys.length; i += 1) {
      if ((keys[i] ?? 0) < (keys[i - 1] ?? 0)) { ordered = false; break; }
    }
    for (const at of ordered ? keys : keys.sort((a, b) => a - b)) {
      const segment = this.segments[at];
      const found = counts.get(at);
      if (segment === undefined || found === undefined) continue;
      const owner = segment.owner ?? firstSession;
      if (owner === undefined || !listed.has(owner)) continue;
      const tally = tallies.get(owner) ?? {
        matchCount: 0, snippet: null, targetSeq: null, lastMatchSeq: -1,
      };
      tally.matchCount += found;
      tally.lastMatchSeq = segment.seq;
      if (tally.snippet === null) {
        tally.snippet = makeSnippet(segment.text, needle);
        tally.targetSeq = segment.seq;
      }
      tallies.set(owner, tally);
    }

    const hits: (SearchHit & { lastMatchSeq: number })[] = [];
    for (const { session, archived } of listed.values()) {
      const tally = tallies.get(session.id);
      const titleCount = countOccurrences(session.title.toLowerCase(), needle);
      const matchCount = titleCount + (tally?.matchCount ?? 0);
      if (matchCount === 0) continue;
      hits.push({
        sessionId: session.id,
        title: session.title,
        archived,
        matchCount,
        snippet: tally?.snippet ?? makeSnippet(session.title, needle),
        targetSeq: tally?.targetSeq ?? null,
        lastMatchSeq: tally?.lastMatchSeq ?? -1,
      });
    }
    // The conversation where it was said most recently first; a title-only
    // hit has no message to rank by and goes last.
    hits.sort((a, b) => b.lastMatchSeq - a.lastMatchSeq);
    return hits.map(({ lastMatchSeq: _last, ...hit }) => hit);
  }
}

export function searchSessions(
  events: readonly ChainEvent[],
  sessions: readonly SessionSummary[],
  archivedSessions: readonly SessionSummary[],
  query: string,
): SearchHit[] {
  const index = new SessionSearchIndex(false);
  index.update(events);
  return index.search(sessions, archivedSessions, query);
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
