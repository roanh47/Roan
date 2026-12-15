/**
 * Append-only event store for the Roan chain.
 *
 * One SQLite file holds every chain. Events are immutable: this module offers no
 * update and no delete. `seq` is assigned here, by the node that appends, and is
 * strictly increasing per chain starting at 1.
 *
 * Concurrency: `seq` allocation and the insert happen inside a single
 * `BEGIN IMMEDIATE` transaction, so two processes appending to the same chain
 * cannot hand out the same number. `(chain, seq)` is the primary key and
 * `(chain, id)` is unique, which makes an append with an id already present a
 * no-op that returns the stored event.
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  DatabaseSync,
  type SQLOutputValue,
  type StatementSync,
} from "node:sqlite";

// The protocol module (`src/protocol/types.ts`) is not in the tree yet; the task
// contract is mirrored here. When that module lands, this block should become
// `export type { Event, EventType } from "../protocol/types.js";`.
export type EventType =
  | "message"
  | "assistant"
  | "tool_call"
  | "tool_result"
  | "error"
  | "turn_start"
  | "turn_end"
  | "env"
  | "session"
  | "session_title"
  | "checkpoint"
  | "workspace"
  | "node"
  | "node_remove"
  | "node_revoke"
  | "invite_create"
  | "invite_revoke"
  | "invite_redeem"
  | "device_credential"
  | "mcp_server"
  | "tool_rule"
  | "tool_approval"
  | "approval_request"
  | "blob"
  | "goal"
  | "goal_update"
  | "memory"
  | "plan_mode"
  | "session_model"
  | "todo"
  | "cron_job"
  | "command"
  | "reasoning"
  | "device_grant"
  | "device_result"
  | "probe"
  | "compaction"
  | "webhook";

export interface Event {
  v: 1;
  /**
   * Fields a newer build wrote on the envelope that this build does not
   * know. They are stored and forwarded verbatim (see `extra` below);
   * this build never reads them.
   */
  [key: string]: unknown;
  chain: string;
  seq: number;
  id: string;
  node: string;
  ts: number;
  type: EventType;
  data: unknown;
}

/** An event as handed to `append`: the store assigns `chain` (if absent) and `seq`. */
export interface NewEvent {
  v?: 1;
  /** Unknown envelope fields from a peer; preserved, never interpreted. */
  [key: string]: unknown;
  chain?: string;
  id: string;
  node: string;
  ts?: number;
  type: EventType;
  data?: unknown;
}

export interface ChainSummary {
  chain: string;
  /** Number of events in the chain. */
  count: number;
  /** Highest seq in the chain. */
  head: number;
}

export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreError";
  }
}

/** The types this build knows; the store also preserves unknown tokens. */
export const KNOWN_EVENT_TYPES: ReadonlySet<string> = new Set<EventType>([
  "message",
  "assistant",
  "tool_call",
  "tool_result",
  "error",
  "turn_start",
  "turn_end",
  "env",
  "session",
  "session_title",
  "checkpoint",
  "workspace",
  "node",
  "node_remove",
  "node_revoke",
  "invite_create",
  "invite_revoke",
  "invite_redeem",
  "device_credential",
  "mcp_server",
  "tool_rule",
  "tool_approval",
  "approval_request",
  "blob",
  "goal",
  "goal_update",
  "memory",
  "plan_mode",
  "session_model",
  "todo",
  "cron_job",
  "command",
  "reasoning",
  "device_grant",
  "device_result",
  "probe",
  "compaction",
  "webhook",
]);

const DEFAULT_LIMIT = 1000;
const MAX_LIMIT = 10_000;

/**
 * Bounds every writer and every peer is held to. The data cap is sized so
 * one event always fits one peer frame (16 MiB) with room for its envelope:
 * an event larger than the frame could never sync, and its presence would
 * wedge every reconnect on the same undeliverable catch-up. The largest
 * legitimate payloads — an 8 MiB tool output, an 8 MiB blob chunk as
 * base64 — stay well under it.
 */
export const MAX_EVENT_DATA_CHARS = 15_000_000;
const MAX_FIELD_CHARS = 512;
/** 9999-12-31; beyond this a ts is corruption, not clock skew. */
export const MAX_EVENT_TS = 253_402_300_799_999;
/**
 * An event type is a token, not necessarily one this build knows. A newer
 * device may write a type an older one has never seen; the chain is the
 * record, so the older device stores and forwards it verbatim and its
 * folds ignore what they do not recognise. Refusing it instead made one
 * new event type a poison pill: sync failed, reconnected, was offered the
 * same event, and failed for ever.
 */
const EVENT_TYPE_TOKEN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

export function isEventTypeToken(value: unknown): boolean {
  return typeof value === "string" && EVENT_TYPE_TOKEN.test(value);
}

/** The envelope fields this build knows; anything else is preserved as-is. */
const KNOWN_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  "v",
  "chain",
  "seq",
  "id",
  "node",
  "ts",
  "type",
  "data",
]);

/**
 * Envelope fields this build does not recognise, as a plain record.
 *
 * A newer device may add a field (an origin, a signature) beside the ones
 * above. Dropping it here would make every older device a silent eraser:
 * the event would sync onward without the field, and the newer device's
 * own copy would be the only one left whole. So unknown fields ride in
 * the `extra` column and are merged back on read, exactly like unknown
 * event types are preserved rather than refused.
 */
function unknownEnvelopeFields(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([key]) => !KNOWN_ENVELOPE_KEYS.has(key)),
  );
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  chain TEXT    NOT NULL,
  seq   INTEGER NOT NULL,
  id    TEXT    NOT NULL,
  node  TEXT    NOT NULL,
  ts    INTEGER NOT NULL,
  type  TEXT    NOT NULL,
  data  TEXT    NOT NULL,
  extra TEXT,
  PRIMARY KEY (chain, seq),
  UNIQUE (chain, id)
) STRICT;
`;

interface EventRow {
  chain: string;
  seq: number;
  id: string;
  node: string;
  ts: number;
  type: string;
  data: string;
}

function asString(value: SQLOutputValue | undefined, field: string): string {
  if (typeof value !== "string") {
    throw new StoreError(`corrupt row: ${field} is not text`);
  }
  return value;
}

function asNumber(value: SQLOutputValue | undefined, field: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return value;
  }
  // node:sqlite can return bigint for integers when readBigInts is enabled.
  if (
    typeof value === "bigint" &&
    value >= BigInt(-Number.MAX_SAFE_INTEGER) &&
    value <= BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return Number(value);
  }
  throw new StoreError(`corrupt row: ${field} is not an integer`);
}

function toEvent(row: Record<string, SQLOutputValue>): Event {
  const type = asString(row["type"], "type");
  if (!isEventTypeToken(type)) {
    throw new StoreError(`corrupt row: event type ${JSON.stringify(type.slice(0, 64))} is not a token`);
  }
  const raw = asString(row["data"], "data");
  let data: unknown;
  try {
    data = JSON.parse(raw) as unknown;
  } catch {
    throw new StoreError("corrupt row: data is not valid JSON");
  }
  const seq = asNumber(row["seq"], "seq");
  const ts = asNumber(row["ts"], "ts");
  if (seq < 1) throw new StoreError("corrupt row: seq is not positive");
  if (ts < 0 || ts > MAX_EVENT_TS) throw new StoreError("corrupt row: ts is out of range");
  const rawExtra = row["extra"];
  let extra: Record<string, unknown> = {};
  if (typeof rawExtra === "string" && rawExtra.length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawExtra) as unknown;
    } catch {
      throw new StoreError("corrupt row: extra is not valid JSON");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new StoreError("corrupt row: extra is not an object");
    }
    extra = unknownEnvelopeFields(parsed as Record<string, unknown>);
  } else if (rawExtra !== null && rawExtra !== undefined) {
    throw new StoreError("corrupt row: extra is not text");
  }
  return {
    ...extra,
    v: 1,
    chain: asString(row["chain"], "chain"),
    seq,
    id: asString(row["id"], "id"),
    node: asString(row["node"], "node"),
    ts,
    // A type this build does not know is preserved, not refused (see
    // EVENT_TYPE_TOKEN); folds switch on the types they recognise.
    type: type as EventType,
    data,
  };
}

function requireId(value: string, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new StoreError(`${field} must be a non-empty string`);
  }
  if (value.length > MAX_FIELD_CHARS) {
    throw new StoreError(`${field} is ${String(value.length)} characters; the limit is ${String(MAX_FIELD_CHARS)}`);
  }
  return value;
}

function normalizeNewEvent(chain: string, input: NewEvent): {
  id: string;
  node: string;
  ts: number;
  type: EventType;
  data: string;
  /** Serialised unknown envelope fields, or null when there are none. */
  extra: string | null;
  extraFields: Record<string, unknown>;
} {
  requireId(chain, "chain");
  if (input === null || typeof input !== "object") {
    throw new StoreError("event must be an object");
  }
  if (input.v !== undefined && input.v !== 1) {
    throw new StoreError(`unsupported event version: ${String(input.v)}`);
  }
  if (input.chain !== undefined && input.chain !== chain) {
    throw new StoreError(
      `event chain ${JSON.stringify(input.chain)} does not match append chain ${JSON.stringify(chain)}`,
    );
  }
  const id = requireId(input.id, "event.id");
  const node = requireId(input.node, "event.node");
  if (!isEventTypeToken(input.type)) {
    throw new StoreError(`event.type is not a type token: ${JSON.stringify(String(input.type as unknown).slice(0, 64))}`);
  }
  const ts = input.ts ?? Date.now();
  if (!Number.isSafeInteger(ts) || ts < 0 || ts > MAX_EVENT_TS) {
    throw new StoreError("event.ts must be an integer timestamp in range");
  }
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(input.data ?? null);
  } catch {
    // Circular structures and BigInts are a caller bug with a name, not a
    // raw TypeError escaping past every StoreError handler.
    throw new StoreError("event.data is not JSON-serializable");
  }
  if (serialized === undefined) {
    throw new StoreError("event.data is not JSON-serializable");
  }
  if (serialized.length > MAX_EVENT_DATA_CHARS) {
    throw new StoreError(
      `event.data is ${String(serialized.length)} characters serialised; the limit is ${String(MAX_EVENT_DATA_CHARS)} so one event always fits one peer frame`,
    );
  }
  const extraFields = unknownEnvelopeFields(input);
  let extra: string | null = null;
  if (Object.keys(extraFields).length > 0) {
    try {
      extra = JSON.stringify(extraFields);
    } catch {
      throw new StoreError("event envelope fields are not JSON-serializable");
    }
    if (extra === undefined || extra.length > MAX_EVENT_DATA_CHARS) {
      throw new StoreError(
        `event envelope fields exceed the ${String(MAX_EVENT_DATA_CHARS)} character limit so one event always fits one peer frame`,
      );
    }
  }
  return { id, node, ts, type: input.type, data: serialized, extra, extraFields };
}

/** Block the thread for `ms`; DatabaseSync has no async variant to await. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function journalMode(db: DatabaseSync): string {
  const row = db.prepare("PRAGMA journal_mode").get();
  const mode = row?.["journal_mode"];
  return typeof mode === "string" ? mode.toLowerCase() : "";
}

/**
 * Switch the file to WAL. Several processes may open the same fresh file at
 * once, and the mode change needs a brief exclusive lock, so retry while the
 * busy timeout does its part.
 */
function enableWal(db: DatabaseSync): void {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      db.exec("PRAGMA journal_mode = WAL;");
      return;
    } catch (err) {
      if (journalMode(db) === "wal") {
        return;
      }
      if (attempt === 5) {
        throw err;
      }
      sleepSync(50 * attempt);
    }
  }
}

export class EventStore {
  private readonly db: DatabaseSync;
  private closed = false;

  private readonly selectById: StatementSync;
  private readonly selectNextSeq: StatementSync;
  private readonly insertEvent: StatementSync;
  private readonly selectRange: StatementSync;
  private readonly selectHead: StatementSync;
  private readonly selectChains: StatementSync;
  private readonly selectIdAt: StatementSync;
  private readonly selectHasId: StatementSync;
  /** Prepared statements for the dynamic typed/containing reads, by SQL. */
  private readonly dynamic = new Map<string, StatementSync>();
  private readonly appendListeners = new Set<(event: Event) => void>();

  private constructor(path: string) {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true });
    }
    this.db = new DatabaseSync(path);
    try {
      // busy_timeout first: every later statement, including the WAL switch
      // and schema creation, may race another process opening the same file.
      this.db.exec("PRAGMA busy_timeout = 5000;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
      if (journalMode(this.db) !== "wal") {
        enableWal(this.db);
      }
      this.db.exec(SCHEMA);
      // Files written before unknown envelope fields were preserved have no
      // `extra` column; add it in place. Existing rows read back with no
      // extra fields, which is exactly what they were stored as.
      const columns = this.db.prepare("PRAGMA table_info(events)").all();
      if (!columns.some((column) => column["name"] === "extra")) {
        this.db.exec("ALTER TABLE events ADD COLUMN extra TEXT");
      }

    this.selectById = this.db.prepare(
      "SELECT chain, seq, id, node, ts, type, data, extra FROM events WHERE chain = :chain AND id = :id",
    );
    this.selectNextSeq = this.db.prepare(
      "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM events WHERE chain = :chain",
    );
    this.insertEvent = this.db.prepare(
      `INSERT INTO events (chain, seq, id, node, ts, type, data, extra)
       VALUES (:chain, :seq, :id, :node, :ts, :type, :data, :extra)`,
    );
    this.selectRange = this.db.prepare(
      `SELECT chain, seq, id, node, ts, type, data, extra FROM events
       WHERE chain = :chain AND seq >= :from
       ORDER BY seq ASC
       LIMIT :limit`,
    );
    this.selectHead = this.db.prepare(
      "SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE chain = :chain",
    );
    this.selectChains = this.db.prepare(
      `SELECT chain, COUNT(*) AS count, MAX(seq) AS head
       FROM events GROUP BY chain ORDER BY chain ASC`,
    );
    // Existence and id-at-seq must not parse the payload: replication asks
    // both for every incoming event, and a tool result can be megabytes.
    this.selectIdAt = this.db.prepare(
      "SELECT id FROM events WHERE chain = :chain AND seq = :seq",
    );
      this.selectHasId = this.db.prepare(
        "SELECT 1 AS present FROM events WHERE chain = :chain AND id = :id LIMIT 1",
      );
    } catch (error) {
      // A half-open store (disk full at schema creation, a corrupt file)
      // must not leak the handle or leave the file locked for recovery.
      try {
        this.db.close();
      } catch {
        // The original failure is the one worth surfacing.
      }
      throw error;
    }
  }

  /** Open (creating if needed) the database file at `path`. Use `:memory:` for tests. */
  static open(path: string): EventStore {
    if (typeof path !== "string" || path.length === 0) {
      throw new StoreError("database path must be a non-empty string");
    }
    return new EventStore(path);
  }

  /**
   * Append one event to `chain`, assigning the next `seq`.
   *
   * If an event with the same id already exists in the chain, nothing is written
   * and the stored event is returned (first write wins; the store never updates).
   */
  append(chain: string, event: NewEvent, options?: { readonly notify?: boolean }): Event {
    const stored = this.appendBatch(chain, [event], options)[0];
    if (stored === undefined) throw new StoreError("append stored nothing");
    return stored;
  }

  /**
   * Append many events in one transaction, assigning consecutive seqs.
   *
   * Same contract as `append` per event — an id already present is a no-op
   * returning the stored event, listeners fire after COMMIT and only for
   * events actually written — but a replication catch-up frame pays one
   * BEGIN/COMMIT instead of one per event. Every event is validated before
   * the transaction opens, so a bad event late in the batch writes nothing.
   */
  appendBatch(
    chain: string,
    events: readonly NewEvent[],
    options?: { readonly notify?: boolean },
  ): Event[] {
    const normalized = events.map((event) => normalizeNewEvent(chain, event));
    this.assertOpen();
    if (normalized.length === 0) return [];

    const stored: Event[] = [];
    const written: Event[] = [];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const next = this.selectNextSeq.get({ chain });
      if (next === undefined) throw new StoreError("could not allocate seq");
      let seq = asNumber(next["seq"], "seq");
      for (const event of normalized) {
        const existing = this.selectById.get({ chain, id: event.id });
        if (existing !== undefined) {
          stored.push(toEvent(existing));
          continue;
        }
        this.insertEvent.run({
          chain, seq, id: event.id, node: event.node,
          ts: event.ts, type: event.type, data: event.data, extra: event.extra,
        });
        const eventStored: Event = {
          ...event.extraFields,
          v: 1, chain, seq, id: event.id, node: event.node,
          ts: event.ts, type: event.type,
          data: JSON.parse(event.data) as unknown,
        };
        seq += 1;
        stored.push(eventStored);
        written.push(eventStored);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.rollback();
      throw err;
    }
    // Only after COMMIT: a listener must never see an event that could still
    // roll back. Replication uses this to push new events to its peers.
    if (options?.notify !== false) {
      for (const event of written) {
        for (const listener of this.appendListeners) {
          try {
            listener(event);
          } catch {
            // The event is durable; a listener is a notification, not part
            // of the write. Its failure must neither make the caller read
            // a committed append as failed (and retry or report loss) nor
            // starve the listeners behind it — replication forwarding is
            // one of them. Listeners that can fail handle their own errors.
          }
        }
      }
    }
    return stored;
  }

  /**
   * Called after every append that commits, unless the writer asked for silence.
   * Returns a function that removes the listener again.
   */
  onAppend(listener: (event: Event) => void): () => void {
    this.appendListeners.add(listener);
    return () => {
      this.appendListeners.delete(listener);
    };
  }

  /**
   * Read events from `fromSeq` (inclusive) upward, at most `limit`, oldest
   * first. `fromSeq` defaults to 1; `limit` defaults to 1000.
   *
   * The limit is honoured, not silently capped: asking for 100_000 on a
   * 50_000-event chain returns 50_000 events, paged through the index in
   * MAX_LIMIT rows at a time. The old silent cap at 10_000 meant every
   * caller that asked for "the whole chain" (turn context, sessions, env,
   * roster) quietly folded only the first 10_000 events once a chain grew
   * past that. Callers that want everything use `readAllEvents`.
   */
  read(chain: string, fromSeq = 1, limit = DEFAULT_LIMIT): Event[] {
    this.assertOpen();
    requireId(chain, "chain");
    if (!Number.isSafeInteger(fromSeq) || fromSeq < 1) {
      throw new StoreError("fromSeq must be a positive integer");
    }
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new StoreError("limit must be a positive integer");
    }
    const events: Event[] = [];
    let cursor = fromSeq;
    while (events.length < limit) {
      const pageSize = Math.min(MAX_LIMIT, limit - events.length);
      const rows = this.selectRange.all({ chain, from: cursor, limit: pageSize });
      for (const row of rows) events.push(toEvent(row));
      if (rows.length < pageSize) break;
      // Advance past the last seq actually read, not by count: a hole in a
      // damaged chain must not make the next page re-read or skip events.
      cursor = (events[events.length - 1]?.seq ?? cursor) + 1;
    }
    return events;
  }

  /** Highest seq in `chain`, or 0 when the chain has no events. */
  head(chain: string): number {
    this.assertOpen();
    requireId(chain, "chain");
    const row = this.selectHead.get({ chain });
    if (row === undefined) {
      return 0;
    }
    return asNumber(row["seq"], "seq");
  }

  /**
   * The event with `id` in `chain`, or undefined when it is not there.
   *
   * Replication asks this to tell "I already have this" from "this is new", and
   * the answer must come from storage rather than from a copy in memory.
   */
  eventById(chain: string, id: string): Event | undefined {
    this.assertOpen();
    requireId(chain, "chain");
    requireId(id, "id");
    const row = this.selectById.get({ chain, id });
    if (row === undefined) {
      return undefined;
    }
    return toEvent(row);
  }

  /** Whether `id` is already in `chain`, without parsing its payload. */
  hasEvent(chain: string, id: string): boolean {
    this.assertOpen();
    requireId(chain, "chain");
    requireId(id, "id");
    return this.selectHasId.get({ chain, id }) !== undefined;
  }

  /** Id of the event at `seq`, or undefined; payload is not parsed. */
  idAt(chain: string, seq: number): string | undefined {
    this.assertOpen();
    requireId(chain, "chain");
    if (!Number.isSafeInteger(seq) || seq < 1) return undefined;
    const row = this.selectIdAt.get({ chain, seq });
    return row === undefined ? undefined : asString(row["id"], "id");
  }

  private prepareDynamic(sql: string): StatementSync {
    let statement = this.dynamic.get(sql);
    if (statement === undefined) {
      statement = this.db.prepare(sql);
      this.dynamic.set(sql, statement);
    }
    return statement;
  }

  /**
   * Events of the given types only, oldest first unless `order: "desc"`.
   *
   * Folds that care about a few types (roster, workspace, MCP servers, env)
   * used to read and JSON-parse the whole chain to find them; on a long
   * chain that parse, repeated at every boot, was the startup cost. SQLite
   * filters on `type` and only matching payloads are parsed. `afterSeq`
   * bounds the scan for incremental readers; `limit` caps the result.
   */
  readTypes(
    chain: string,
    types: readonly EventType[],
    options?: { readonly afterSeq?: number; readonly limit?: number; readonly order?: "asc" | "desc" },
  ): Event[] {
    this.assertOpen();
    requireId(chain, "chain");
    if (types.length === 0) return [];
    for (const type of types) {
      if (!isEventTypeToken(type)) {
        throw new StoreError(`event type is not a type token: ${JSON.stringify(String(type).slice(0, 64))}`);
      }
    }
    const afterSeq = options?.afterSeq ?? 0;
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
      throw new StoreError("afterSeq must be a non-negative integer");
    }
    const limit = options?.limit;
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
      throw new StoreError("limit must be a positive integer");
    }
    const placeholders = types.map((_, i) => `:t${String(i)}`).join(", ");
    const direction = options?.order === "desc" ? "DESC" : "ASC";
    const sql =
      `SELECT chain, seq, id, node, ts, type, data, extra FROM events ` +
      `WHERE chain = :chain AND seq > :afterSeq AND type IN (${placeholders}) ` +
      `ORDER BY seq ${direction}` + (limit === undefined ? "" : " LIMIT :limit");
    const params: Record<string, string | number> = { chain, afterSeq };
    types.forEach((type, i) => { params[`t${String(i)}`] = type; });
    if (limit !== undefined) params["limit"] = limit;
    return this.prepareDynamic(sql).all(params).map(toEvent);
  }

  /**
   * Candidate events whose stored JSON contains `needle` (already
   * lowercase), from `fromSeq` upward, at most `limit`.
   *
   * A superset filter for search: SQLite scans the raw text in C and only
   * candidates are parsed and verified in JS, so an absent or rare needle
   * no longer JSON-parses the whole chain. The caller must only pass a
   * needle that JSON encoding cannot hide (see `src/chain/search.ts`):
   * SQLite `lower()` folds ASCII only, so the needle must be ASCII too.
   */
  readContaining(chain: string, needle: string, fromSeq: number, limit: number): Event[] {
    this.assertOpen();
    requireId(chain, "chain");
    requireId(needle, "needle");
    if (!Number.isSafeInteger(fromSeq) || fromSeq < 1) {
      throw new StoreError("fromSeq must be a positive integer");
    }
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new StoreError("limit must be a positive integer");
    }
    const sql =
      "SELECT chain, seq, id, node, ts, type, data, extra FROM events " +
      "WHERE chain = :chain AND seq >= :from AND instr(lower(data), :needle) > 0 " +
      "ORDER BY seq ASC LIMIT :limit";
    return this.prepareDynamic(sql)
      .all({ chain, from: fromSeq, needle, limit })
      .map(toEvent);
  }

  /** Every known chain with its event count and head. Ordered by chain name. */
  chains(): ChainSummary[] {
    this.assertOpen();
    return this.selectChains.all().map((row) => ({
      chain: asString(row["chain"], "chain"),
      count: asNumber(row["count"], "count"),
      head: asNumber(row["head"], "head"),
    }));
  }

  /**
   * SQLite's own integrity check: an empty list is a healthy file.
   * Anything else names the damage (a truncated page, a torn write) —
   * the recovery path quarantines on this, it never guesses past it.
   */
  integrity(): string[] {
    this.assertOpen();
    const rows = this.db.prepare("PRAGMA integrity_check").all();
    const problems: string[] = [];
    for (const row of rows) {
      const value = row["integrity_check"];
      if (typeof value === "string" && value !== "ok") problems.push(value);
      else if (typeof value !== "string") problems.push("integrity_check returned a non-text row");
    }
    return problems;
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.db.close();
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new StoreError("event store is closed");
    }
  }

  private rollback(): void {
    try {
      this.db.exec("ROLLBACK");
    } catch {
      // The transaction is already gone (e.g. the commit itself failed); the
      // original error is the one worth surfacing.
    }
  }
}

/**
 * The whole chain, oldest first, however long it is. Pages through `read`
 * so no caller has to guess a limit big enough — a guessed limit is a
 * silent truncation waiting for the chain to outgrow it.
 */
export function readAllEvents(store: EventStore, chain: string): Event[] {
  const events: Event[] = [];
  let cursor = 1;
  for (;;) {
    const page = store.read(chain, cursor, MAX_LIMIT);
    events.push(...page);
    if (page.length < MAX_LIMIT) return events;
    cursor = (page[page.length - 1]?.seq ?? cursor) + 1;
  }
}
