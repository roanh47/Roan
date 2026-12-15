/**
 * Keeping local secrets when an older snapshot arrives without them.
 *
 * Every sign-in travels in the env (rules 7 and 9), so the chain's copy is
 * normally the truth. But a snapshot packed before a token existed — by an
 * older version, or by a device that had not received it yet — must not
 * delete the token this device already holds. Absence is ambiguous: it can
 * mean "not created yet when that snapshot was packed" or "deleted". We
 * resolve the ambiguity towards keeping the secret, because a wrongly kept
 * token can be removed again on the screen, while a wrongly deleted one is
 * gone everywhere once this device republishes.
 *
 * Removal therefore has an explicit form: the remove frames write the file
 * with the secret field set to `null` (a tombstone), and a tombstone is
 * adopted as-is. Deleting a token file by hand, or clearing it on an old
 * version that deleted the file, is best-effort only: a peer that still
 * holds the file keeps it and will republish it. That is the documented
 * cost of never losing a secret to a stale snapshot.
 */

import { sha256Hex } from "./pack.js";
import { decodeEnvEntry } from "./snapshot.js";
import type { EnvEntry } from "./types.js";

/** Root env files that can carry a key, token or secret. Written owner-only. */
export const TOKEN_BEARING_ROOT_FILES: ReadonlySet<string> = new Set([
  "config.json",
  "providers.json",
  "github.json",
  "webhooks.json",
  "generate.json",
]);

/** True for a path whose contents may hold a secret: owner-only on disk. */
export function isTokenBearingPath(relPath: string): boolean {
  return TOKEN_BEARING_ROOT_FILES.has(relPath) || relPath.startsWith("mcp/tokens/");
}

type Record_ = Record<string, unknown>;

function asRecord(value: unknown): Record_ | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record_)
    : null;
}

function parseEntry(entry: EnvEntry): Record_ | null {
  try {
    return asRecord(JSON.parse(decodeEnvEntry(entry).toString("utf8")) as unknown);
  } catch {
    return null;
  }
}

function hasSecret(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * Fill one secret field from the local copy when the incoming copy lacks it.
 * An explicit `null` is a removal tombstone and wins; a present secret wins;
 * only an absent or empty field is filled. Returns true when it changed.
 */
function fill(incoming: Record_, local: Record_, field: string): boolean {
  if (incoming[field] === null || hasSecret(incoming[field])) return false;
  if (!hasSecret(local[field])) return false;
  incoming[field] = local[field];
  return true;
}

function fillNested(incoming: Record_, local: Record_, parent: string, fields: readonly string[]): boolean {
  const localChild = asRecord(local[parent]);
  if (localChild === null) return false;
  const incomingChild = asRecord(incoming[parent]);
  if (incomingChild === null) {
    // No section at all incoming: keep only the secret fields of the local
    // one, not the whole section (its other settings may be stale).
    const kept: Record_ = {};
    for (const field of fields) if (hasSecret(localChild[field])) kept[field] = localChild[field];
    if (Object.keys(kept).length === 0) return false;
    incoming[parent] = kept;
    return true;
  }
  let changed = false;
  for (const field of fields) changed = fill(incomingChild, localChild, field) || changed;
  return changed;
}

/** Provider accounts: fill a missing key on the account with the same id. */
function fillProviderKeys(incoming: Record_, local: Record_): boolean {
  if (!Array.isArray(incoming["accounts"]) || !Array.isArray(local["accounts"])) return false;
  const localById = new Map<string, Record_>();
  for (const raw of local["accounts"]) {
    const account = asRecord(raw);
    if (account !== null && typeof account["id"] === "string") localById.set(account["id"], account);
  }
  let changed = false;
  for (const raw of incoming["accounts"]) {
    const account = asRecord(raw);
    if (account === null || typeof account["id"] !== "string") continue;
    const localAccount = localById.get(account["id"]);
    if (localAccount !== undefined) changed = fill(account, localAccount, "apiKey") || changed;
  }
  return changed;
}

/** Which secret fields each token-bearing file may keep from the local copy. */
function mergeSecrets(relPath: string, incoming: Record_, local: Record_): boolean {
  switch (relPath) {
    case "config.json": {
      let changed = fill(incoming, local, "apiKey");
      changed = fillNested(incoming, local, "voice", ["ttsApiKey", "sttApiKey"]) || changed;
      return changed;
    }
    case "providers.json":
      return fillProviderKeys(incoming, local);
    case "github.json":
      return fill(incoming, local, "token");
    case "webhooks.json":
      return fillNested(incoming, local, "outbound", ["secret"]);
    case "generate.json":
      return fill(incoming, local, "apiKey");
    default: {
      // mcp/tokens/<id>.json: the token and what renews it.
      let changed = fill(incoming, local, "token");
      changed = fill(incoming, local, "refreshToken") || changed;
      changed = fill(incoming, local, "clientSecret") || changed;
      return changed;
    }
  }
}

function rebuilt(entry: EnvEntry, value: Record_): EnvEntry {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const bytes = Buffer.from(text, "utf8");
  return { ...entry, content: text, encoding: "utf8", size: bytes.byteLength, sha256: sha256Hex(bytes) };
}

/**
 * The entries to actually write: the incoming snapshot, plus any local
 * token-bearing file the snapshot does not mention at all, with secret
 * fields filled from the local copy where the incoming file lacks them.
 * Everything else is replaced exactly as the snapshot says.
 */
export function preserveLocalSecrets(
  incoming: readonly EnvEntry[],
  local: readonly EnvEntry[],
): EnvEntry[] {
  const localByPath = new Map(local.map((entry) => [entry.path, entry] as const));
  const incomingPaths = new Set(incoming.map((entry) => entry.path));
  const out: EnvEntry[] = [];

  for (const entry of incoming) {
    const localEntry = localByPath.get(entry.path);
    if (
      entry.kind !== "file" ||
      localEntry === undefined ||
      localEntry.kind !== "file" ||
      !isTokenBearingPath(entry.path)
    ) {
      out.push(entry);
      continue;
    }
    const incomingJson = parseEntry(entry);
    const localJson = parseEntry(localEntry);
    if (incomingJson === null || localJson === null) {
      out.push(entry);
      continue;
    }
    out.push(mergeSecrets(entry.path, incomingJson, localJson) ? rebuilt(entry, incomingJson) : entry);
  }

  // A token file the snapshot never mentions: an older snapshot, not a
  // removal (removals are tombstones). Keep the local file whole, and make
  // sure its parent directories exist in the result too.
  for (const entry of local) {
    if (entry.kind !== "file" || incomingPaths.has(entry.path) || !isTokenBearingPath(entry.path)) continue;
    const segments = entry.path.split("/");
    for (let depth = 1; depth < segments.length; depth += 1) {
      const dir = segments.slice(0, depth).join("/");
      if (!incomingPaths.has(dir) && !out.some((kept) => kept.path === dir)) {
        const localDir = localByPath.get(dir);
        if (localDir !== undefined && localDir.kind === "dir") out.push(localDir);
      }
    }
    out.push(entry);
  }

  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
