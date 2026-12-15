import { appendFile, mkdir, rename, stat, unlink } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  createAuditLog,
  type AuditDecision,
  type AuditEntry,
  type AuditEntryInput,
  type AuditLog,
} from "../safety/audit-log.js";
import { redact } from "../protocol/redact.js";

/**
 * The audit log on disk: one JSON line per tool decision, in this device's
 * local workspace (`workspace/logs/audit.jsonl`).
 *
 * Local and never synced, by design: it is a log of what this machine did,
 * and rule 9 exempts logs (and the local workspace) from sync. Another
 * device has its own log for the calls it executed. Entries are redacted on
 * the way in, the file rotates at a byte cap keeping a few archives, and a
 * restart restores the recent tail so sequence numbers keep counting.
 * Writes are queued and never block a tool call; a failed write is reported
 * through `onError` and dropped, because the log is a record, not an arbiter.
 */

export const AUDIT_MAX_BYTES = 1024 * 1024;
export const AUDIT_MAX_FILES = 3;
export const AUDIT_CAPACITY = 500;

export interface PersistedAuditLog extends AuditLog {
  readonly file: string;
  /** Resolves once every queued write is on disk. */
  flush(): Promise<void>;
}

export interface AuditStoreOptions {
  readonly file: string;
  readonly capacity?: number;
  readonly maxBytes?: number;
  readonly maxFiles?: number;
  readonly now?: () => number;
  readonly onError?: (message: string) => void;
}

/** `workspace/logs/audit.jsonl`, next to the daemon's own log. */
export function auditFilePath(workspace: string): string {
  return join(workspace, "logs", "audit.jsonl");
}

function isDecision(value: unknown): value is AuditDecision {
  return value === "allow" || value === "ask" || value === "deny";
}

/** One stored line back into an entry; anything malformed is skipped. */
export function parseAuditLine(line: string): AuditEntry | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const seq = record["seq"];
  const at = record["at"];
  const tool = record["tool"];
  const decision = record["decision"];
  const paths = record["paths"];
  const reason = record["reason"];
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq <= 0) return null;
  if (typeof tool !== "string" || tool.length === 0) return null;
  if (!isDecision(decision)) return null;
  if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string")) return null;
  return Object.freeze({
    seq,
    at: typeof at === "number" && Number.isFinite(at) ? at : 0,
    tool,
    decision,
    // Redacted on the way back in too: a line written before redaction
    // covered every field must not re-enter the screen unscrubbed.
    paths: Object.freeze((paths as string[]).map((path) => redact(path))),
    reason: typeof reason === "string" ? redact(reason) : "",
  });
}

/** The recent tail of the file, oldest first. Missing file: no entries. */
function restore(file: string, capacity: number): AuditEntry[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const entries: AuditEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    const entry = parseAuditLine(line);
    if (entry !== null) entries.push(entry);
  }
  return entries.slice(-capacity);
}

async function sizeOf(file: string): Promise<number> {
  try {
    const info = await stat(file);
    return info.isFile() ? info.size : 0;
  } catch {
    return 0;
  }
}

/** audit.jsonl -> audit.jsonl.1 -> audit.jsonl.2, dropping the oldest. */
async function rotate(file: string, maxFiles: number): Promise<void> {
  for (let suffix = maxFiles - 1; suffix >= 1; suffix--) {
    const from = suffix === 1 ? file : `${file}.${String(suffix - 1)}`;
    const to = `${file}.${String(suffix)}`;
    if (suffix === maxFiles - 1) await unlink(to).catch(() => undefined);
    await rename(from, to).catch(() => undefined);
  }
}

export function createPersistedAuditLog(options: AuditStoreOptions): PersistedAuditLog {
  const capacity = options.capacity ?? AUDIT_CAPACITY;
  const maxBytes = options.maxBytes ?? AUDIT_MAX_BYTES;
  const maxFiles = Math.max(1, options.maxFiles ?? AUDIT_MAX_FILES);
  const inner = createAuditLog({
    capacity,
    ...(options.now !== undefined ? { now: options.now } : {}),
    initial: restore(options.file, capacity),
  });
  let queue: Promise<void> = Promise.resolve();

  const append = async (entry: AuditEntry): Promise<void> => {
    await mkdir(dirname(options.file), { recursive: true });
    if ((await sizeOf(options.file)) > maxBytes) await rotate(options.file, maxFiles);
    const line = `${JSON.stringify(entry)}\n`;
    await appendFile(options.file, line, { encoding: "utf8", mode: 0o600 });
  };

  return {
    file: options.file,
    record(input: AuditEntryInput): AuditEntry {
      // Redact at the boundary, every free-text field: the in-memory list
      // the Audit screen reads, the file, and a later restore must all
      // hold the same scrubbed entry (A21/A22 re-walk, round 7).
      const entry = inner.record({
        ...input,
        tool: redact(input.tool),
        paths: input.paths.map((path) => redact(path)),
        reason: redact(input.reason),
      });
      queue = queue
        .then(() => append(entry))
        .catch((error: unknown) => {
          options.onError?.(
            `audit: could not write ${options.file} (${error instanceof Error ? error.message : String(error)})`,
          );
        });
      return entry;
    },
    list: () => inner.list(),
    toLines: () => inner.toLines(),
    size: () => inner.size(),
    flush: () => queue,
  };
}

/** Recent entries, newest first, filtered the way the Audit screen asks. */
export function recentAuditEntries(
  log: AuditLog,
  filter: { limit?: number; decision?: string; query?: string },
): readonly AuditEntry[] {
  const limit =
    typeof filter.limit === "number" && Number.isFinite(filter.limit)
      ? Math.min(500, Math.max(1, Math.floor(filter.limit)))
      : 200;
  const query = (filter.query ?? "").trim().toLowerCase();
  return log
    .list()
    .filter((entry) => filter.decision === undefined || entry.decision === filter.decision)
    .filter(
      (entry) =>
        query.length === 0 ||
        entry.tool.toLowerCase().includes(query) ||
        entry.reason.toLowerCase().includes(query) ||
        entry.paths.some((path) => path.toLowerCase().includes(query)),
    )
    .slice(-limit)
    .reverse();
}
