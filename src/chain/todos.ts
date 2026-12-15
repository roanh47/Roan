/**
 * The agent's task list, as chain state.
 *
 * The list used to live in a Map inside the daemon: a restart lost it, and no
 * other device could see what Roan was working on. Every change is now a
 * `todo` event — one conversation's list, append-only, folded newest per id —
 * so the list travels with the chain and has a screen like everything else.
 *
 * Ops:
 *   {op:"add",    id, text}   a new task; id is chosen by the writer
 *   {op:"doing",  id}         a task is the one being worked on now
 *   {op:"done",   id}         a task is finished (idempotent)
 *   {op:"reopen", id}         a finished task goes back to open
 *   {op:"remove", id}         a task disappears; the id is never reused
 *   {op:"clear"}              every task of this conversation goes away
 *
 * `remove`/`clear` are tombstones: the fold keeps them in memory so an older
 * `add` for the same id cannot resurrect a task later in the chain.
 */

/** One task as the fold returns it. */
export interface TodoEntry {
  readonly id: number;
  readonly text: string;
  readonly done: boolean;
  /** The task being worked on now; done and reopen both clear it. */
  readonly doing: boolean;
}

export interface TodoEventLike {
  readonly type: string;
  readonly data: unknown;
}

const OPS: Record<string, true> = { add: true, doing: true, done: true, reopen: true, remove: true, clear: true };

function isOp(value: unknown): value is string {
  return typeof value === "string" && OPS[value] === true;
}

/**
 * Folds the conversation's `todo` events into the live list.
 *
 * Order is chain order; a later event for the same id wins. Malformed events
 * are skipped rather than wiping the list. `clear` removes everything that was
 * visible at that point in the chain (and stays a tombstone for the fold).
 */
export function todosFromEvents(events: readonly TodoEventLike[], session: string | null): TodoEntry[] {
  if (session === null || session.length === 0) return [];
  const items = new Map<number, TodoEntry>();
  for (const event of events) {
    if (event.type !== "todo") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) continue;
    const record = data as Record<string, unknown>;
    if (record["session"] !== session) continue;
    const op = record["op"];
    if (!isOp(op)) continue;
    if (op === "clear") {
      items.clear();
      continue;
    }
    const id = record["id"];
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1) continue;
    if (op === "add") {
      const text = record["text"];
      if (typeof text !== "string" || text.trim().length === 0) continue;
      items.set(id, { id, text: text.trim(), done: false, doing: false });
      continue;
    }
    if (op === "remove") {
      items.delete(id);
      continue;
    }
    const existing = items.get(id);
    if (existing === undefined) continue;
    items.set(id, {
      ...existing,
      done: op === "done",
      doing: op === "doing",
    });
  }
  return [...items.values()];
}

/** The next id for a conversation: one more than any id ever used, or 1. */
export function nextTodoId(events: readonly TodoEventLike[], session: string | null): number {
  if (session === null) return 1;
  let highest = 0;
  for (const event of events) {
    if (event.type !== "todo") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) continue;
    const record = data as Record<string, unknown>;
    if (record["session"] !== session) continue;
    const id = record["id"];
    if (typeof id === "number" && Number.isInteger(id) && id > highest) highest = id;
  }
  return highest + 1;
}
