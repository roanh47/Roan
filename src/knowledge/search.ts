/**
 * Search the facts and messages the chain already holds.
 *
 * `search.ts` in `src/chain/` answers "which event mentions this text?" over one
 * chain, in chain order. This module answers a different question: "what do we
 * know that matches this?" — it looks at `memory` and `message` events only, ranks
 * the matches, and reports where each one came from so the caller can open the
 * session or the seq it was found in.
 *
 * Three entry points, one ranker:
 *
 * - `searchMemories(db, query, limit)` reads the `events` table directly. That is
 *   the wiring path: one query over the whole store, every chain included.
 * - `searchStoreMemories(store, chain, query, limit)` pages an `EventStore`, for
 *   code that holds a store handle but not the SQLite file.
 * - `searchMemoryEvents(events, query, limit)` is pure, so a test can hand it an
 *   array and the two adapters stay thin.
 *
 * Ranking: for each query word, a hit earns 10 points plus one per repeat (capped
 * at 9), so "covers both words" beats "says one word five times". A `memory` row
 * earns 5 extra: a distilled fact is worth more than the chat it came from. Ties
 * go to the newest seq. Scores are integers, so ordering is stable and testable.
 *
 * Why a scored LIKE read and not FTS5: the search path must not own the schema.
 * `searchStoreMemories` instead keeps a bounded in-memory index per store —
 * the newest `MAX_SCAN` memory/message payloads, lowercased once — and
 * updates it incrementally from the last indexed seq, so a query after the
 * first neither re-reads nor re-lowercases the chain. It is a cache, not
 * state: a restart rebuilds it, and nothing synced lives in it. Ranking
 * happens in JS, where Unicode lowercasing is correct (SQLite's `lower()`
 * is ASCII-only).
 *
 * Garbage in, empty out: an empty query, punctuation, SQL metacharacters or a
 * lone one-letter word all yield `[]`. Nothing in a query reaches SQL as text —
 * words are split to `[\p{L}\p{N}]` runs and bound as parameters — so there is
 * nothing to escape and nothing to inject.
 */

import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";
import type { EventStore } from "../chain/store.js";
import { makeSnippet } from "../chain/search.js";

/** Hits returned when the caller does not say. */
export const DEFAULT_MEMORY_LIMIT = 20;

/** Hard ceiling on `limit`, whatever the caller asks for. */
export const MAX_MEMORY_LIMIT = 200;

/** Event types that count as knowledge; everything else is machinery. */
const MEMORY_TYPES: readonly string[] = ["memory", "message"];

/** Rows read at most, newest first, so a huge chain still answers quickly. */
const MAX_SCAN = 20_000;

/** Distinct query words considered; more is a paragraph, not a query. */
const MAX_TERMS = 16;

/** A one-letter word matches everything; it is not a search. */
const MIN_TERM_CHARS = 2;

/** Characters of a hit kept before it becomes an excerpt around the match. */
const MAX_TEXT_CHARS = 500;

/** Extra weight for a distilled fact over a chat message. */
const MEMORY_TYPE_BONUS = 5;

/** Points per matched word, before repeats. */
const TERM_POINTS = 10;

/** Points per extra occurrence of the same word. */
const REPEAT_POINTS = 1;

/** Repeats counted per word, so one spammy message cannot dominate. */
const MAX_REPEATS = 9;

/** Only an all-ASCII word may be pushed into SQLite's ASCII-only `lower()`. */
const ASCII_TERM = /^[a-z0-9]+$/;

/** Words pushed into SQL to shrink the scan; the rest is scored in JS. */
const MAX_PUSHED_TERMS = 3;

/** Where a hit was found: the chain, the seq, and the session when known. */
export interface MemorySourceRef {
  /** Chain the event belongs to. */
  readonly chain: string;
  /** Seq of the event inside that chain. */
  readonly seq: number;
  /** Session id the event names, when it names one. */
  readonly session?: string;
}

/** One match. */
export interface MemoryHit {
  /** One-line text of the event, capped, centred on the first match when long. */
  readonly text: string;
  /** Integer relevance; higher is better. */
  readonly score: number;
  /** Which kind of row matched. */
  readonly kind: "memory" | "message";
  /** Event the text came from. */
  readonly source: MemorySourceRef;
}

/** What the ranker needs; `Event` fits, and so does a row read from SQLite. */
export interface MemoryEventLike {
  readonly chain: string;
  readonly seq: number;
  readonly type: string;
  readonly data: unknown;
}

/** The parsed part of a memory/message payload that search cares about. */
interface Payload {
  readonly text: string;
  readonly session?: string;
}

/**
 * Split a query into lowercase words.
 *
 * Normalises NFKC (so full-width characters match their plain forms), lowercases,
 * then cuts on everything that is not a letter or a digit. Words shorter than two
 * characters and repeats are dropped, and at most {@link MAX_TERMS} survive. A
 * non-string or a query with no words gives `[]` — never a throw.
 */
export function queryTerms(query: string): string[] {
  if (typeof query !== "string") return [];
  const words = query
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= MIN_TERM_CHARS);

  const seen = new Set<string>();
  const terms: string[] = [];
  for (const word of words) {
    if (seen.has(word)) continue;
    seen.add(word);
    terms.push(word);
    if (terms.length >= MAX_TERMS) break;
  }
  return terms;
}

function resolveLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_MEMORY_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError("memory search limit must be a positive integer");
  }
  return Math.min(limit, MAX_MEMORY_LIMIT);
}

/** First non-empty string among the candidates. */
function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

/**
 * The searchable part of an event payload, or undefined when there is none.
 * Whitespace runs collapse to one space: a hit is a line, not a document.
 */
function payloadOf(data: unknown): Payload | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const record = data as Record<string, unknown>;
  // A fact still waiting in the review queue, one the owner refused, and one
  // the owner forgot are not memories recall may hand back. An approved
  // decision carries the final text and stays searchable.
  if (record["kind"] === "memory_candidate" || record["forgotten"] === true) return undefined;
  if (record["kind"] === "memory_decision" && record["decision"] !== "approved") return undefined;
  const raw = record["text"];
  if (typeof raw !== "string") return undefined;
  const text = raw.replace(/\s+/g, " ").trim();
  if (text.length === 0) return undefined;
  const session = firstString(record["session"], record["source"]);
  return session === undefined ? { text } : { text, session };
}

/** Non-overlapping occurrences of `needle` in an already lowercase haystack. */
function occurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) return count;
    count += 1;
    if (count >= MAX_REPEATS) return count;
    from = index + needle.length;
  }
}

/**
 * Long text becomes an excerpt around the first match, reusing the one-line
 * snippet rule from `chain/search.ts`. Short text is returned whole.
 */
function excerpt(text: string, index: number, matchLength: number): string {
  if (text.length <= MAX_TEXT_CHARS) return text;
  const context = Math.max(20, Math.floor((MAX_TEXT_CHARS - matchLength) / 2));
  return makeSnippet(text, Math.max(0, index), matchLength, context);
}

/** One indexed payload: text, its lowercase form, and where it came from. */
interface Prepared {
  readonly chain: string;
  readonly seq: number;
  readonly kind: "memory" | "message";
  readonly text: string;
  readonly lower: string;
  readonly session?: string;
}

function prepare(event: MemoryEventLike): Prepared | undefined {
  if (!MEMORY_TYPES.includes(event.type)) return undefined;
  const payload = payloadOf(event.data);
  if (payload === undefined) return undefined;
  return {
    chain: event.chain,
    seq: event.seq,
    kind: event.type === "memory" ? "memory" : "message",
    text: payload.text,
    lower: payload.text.toLowerCase(),
    ...(payload.session === undefined ? {} : { session: payload.session }),
  };
}

/** Score one prepared payload, or undefined when it holds no match. */
function scorePrepared(prepared: Prepared, terms: readonly string[]): MemoryHit | undefined {
  const haystack = prepared.lower;
  // Lowercasing a few codepoints changes the length (e.g. "İ"); an offset from
  // the lowercase copy would then point at the wrong place in the original.
  const offsetsAgree = haystack.length === prepared.text.length;

  let matched = 0;
  let score = 0;
  let firstIndex = -1;
  let firstLength = 0;

  for (const term of terms) {
    const count = occurrences(haystack, term);
    if (count === 0) continue;
    matched += 1;
    score += TERM_POINTS + Math.min(count - 1, MAX_REPEATS) * REPEAT_POINTS;
    const index = haystack.indexOf(term);
    if (offsetsAgree && index !== -1 && (firstIndex === -1 || index < firstIndex)) {
      firstIndex = index;
      firstLength = term.length;
    }
  }

  if (matched === 0) return undefined;
  if (prepared.kind === "memory") score += MEMORY_TYPE_BONUS;

  const source: MemorySourceRef =
    prepared.session === undefined
      ? { chain: prepared.chain, seq: prepared.seq }
      : { chain: prepared.chain, seq: prepared.seq, session: prepared.session };

  return {
    text: excerpt(prepared.text, firstIndex, firstLength),
    score,
    kind: prepared.kind,
    source,
  };
}

/** Rank prepared payloads: dedupe restatements, best first, capped. */
function rankPrepared(
  entries: readonly Prepared[],
  terms: readonly string[],
  max: number,
): MemoryHit[] {
  const best = new Map<string, MemoryHit>();
  for (const entry of entries) {
    const hit = scorePrepared(entry, terms);
    if (hit === undefined) continue;
    const key = dedupeKey(hit.text);
    const previous = best.get(key);
    const better =
      previous === undefined ||
      hit.score > previous.score ||
      (hit.score === previous.score && hit.source.seq > previous.source.seq);
    if (better) best.set(key, hit);
  }
  return [...best.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.source.seq - a.source.seq ||
        a.source.chain.localeCompare(b.source.chain),
    )
    .slice(0, max);
}

/** Text used to collapse restatements of the same fact into one hit. */
function dedupeKey(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Search a list of events (pure).
 *
 * Returns at most `limit` hits (default 20, capped at 200), best first. Restated
 * text is reported once: the highest-scoring copy wins, and on a tie the newest
 * seq. A query with no usable words or no match gives `[]`, never a throw.
 */
export function searchMemoryEvents(
  events: readonly MemoryEventLike[],
  query: string,
  limit?: number,
): MemoryHit[] {
  const terms = queryTerms(query);
  const max = resolveLimit(limit);
  if (terms.length === 0) return [];
  const entries: Prepared[] = [];
  for (const event of events) {
    const prepared = prepare(event);
    if (prepared !== undefined) entries.push(prepared);
  }
  return rankPrepared(entries, terms, max);
}

function asText(value: SQLOutputValue | undefined, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`event store row has a non-text ${field}`);
  }
  return value;
}

function asSeq(value: SQLOutputValue | undefined): number {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "bigint" && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  throw new Error("event store row has a non-integer seq");
}

/**
 * Search the `events` table `db` directly, across every chain.
 *
 * Reads at most `MAX_SCAN` newest memory/message rows and ranks them in JS. The
 * ASCII words among the query are also pushed into SQL as `instr(lower(data), …)`
 * filters — a strict superset of the eventual matches, which only shrinks the
 * scan. Non-ASCII words are scored in JS only, because SQLite's `lower()` would
 * not fold `É` to `é`.
 *
 * Throws only what SQLite throws (for example a database without an `events`
 * table); an unparseable payload is skipped rather than fatal.
 */
export function searchMemories(db: DatabaseSync, query: string, limit?: number): MemoryHit[] {
  const terms = queryTerms(query);
  const max = resolveLimit(limit);
  if (terms.length === 0) return [];

  const pushed = terms.filter((term) => ASCII_TERM.test(term)).slice(0, MAX_PUSHED_TERMS);
  let sql = "SELECT chain, seq, type, data FROM events WHERE type IN ('memory', 'message')";
  const params: Record<string, SQLInputValue> = { scan: MAX_SCAN };
  if (pushed.length > 0) {
    // OR, not AND: the JS ranker scores each word separately, so a row matching
    // any one word must survive the filter. The filter is a superset, never a
    // second, differently-behaved notion of "matches".
    const any: string[] = [];
    pushed.forEach((term, index) => {
      any.push(`instr(lower(data), :t${String(index)}) > 0`);
      params[`t${String(index)}`] = term;
    });
    sql += ` AND (${any.join(" OR ")})`;
  }
  sql += " ORDER BY ts DESC, seq DESC LIMIT :scan";

  const rows = db.prepare(sql).all(params);

  const events: MemoryEventLike[] = [];
  for (const row of rows) {
    let data: unknown;
    try {
      data = JSON.parse(asText(row["data"], "data")) as unknown;
    } catch {
      continue;
    }
    events.push({
      chain: asText(row["chain"], "chain"),
      seq: asSeq(row["seq"]),
      type: asText(row["type"], "type"),
      data,
    });
  }

  return searchMemoryEvents(events, query, max);
}

/** The incremental index for one chain in one store. */
interface StoreIndex {
  /** Chain head the entries are current with. */
  head: number;
  /** Newest `MAX_SCAN` prepared payloads, oldest first. */
  entries: Prepared[];
}

/**
 * Indexes by store instance, then chain. A WeakMap, so a closed store's
 * index is collected with it; entries are a cache of chain content, never
 * state of their own.
 */
const storeIndexes = new WeakMap<EventStore, Map<string, StoreIndex>>();

function preparedOf(events: readonly MemoryEventLike[]): Prepared[] {
  const entries: Prepared[] = [];
  for (const event of events) {
    const prepared = prepare(event);
    if (prepared !== undefined) entries.push(prepared);
  }
  return entries;
}

/**
 * The index for `chain`, brought current: built from the newest
 * `MAX_SCAN` payloads, then updated with only the events appended since
 * the last query. A head that moved backwards (a restored chain under
 * the same handle) or a gap larger than the index rebuilds it.
 */
function indexFor(store: EventStore, chain: string): StoreIndex {
  let byChain = storeIndexes.get(store);
  if (byChain === undefined) {
    byChain = new Map();
    storeIndexes.set(store, byChain);
  }
  const head = store.head(chain);
  const cached = byChain.get(chain);
  if (cached !== undefined && cached.head === head) return cached;
  if (cached !== undefined && cached.head < head) {
    const fresh = store.readTypes(chain, ["memory", "message"], {
      afterSeq: cached.head,
      limit: MAX_SCAN + 1,
    });
    if (fresh.length <= MAX_SCAN) {
      cached.entries.push(...preparedOf(fresh));
      if (cached.entries.length > MAX_SCAN) {
        cached.entries.splice(0, cached.entries.length - MAX_SCAN);
      }
      cached.head = head;
      return cached;
    }
  }
  const newest = store.readTypes(chain, ["memory", "message"], {
    order: "desc",
    limit: MAX_SCAN,
  });
  const built: StoreIndex = { head, entries: preparedOf(newest.reverse()) };
  byChain.set(chain, built);
  return built;
}

/**
 * Search one chain through an `EventStore`.
 *
 * For callers that hold a store and not the SQLite handle. The newest
 * `MAX_SCAN` memory/message payloads are indexed in memory and updated
 * incrementally as events append, so repeat queries do not re-read the
 * chain; ranking is the same as `searchMemories`.
 */
export function searchStoreMemories(
  store: EventStore,
  chain: string,
  query: string,
  limit?: number,
): MemoryHit[] {
  const terms = queryTerms(query);
  const max = resolveLimit(limit);
  if (terms.length === 0) return [];
  return rankPrepared(indexFor(store, chain).entries, terms, max);
}
