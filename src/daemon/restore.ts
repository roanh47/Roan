import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { exportChain, importChain } from "../chain/export.js";
import { EventStore } from "../chain/store.js";
import { loadIdentity, newIdentity, saveIdentity, type Identity } from "./identity.js";
import type { RoanPaths } from "./paths.js";

/**
 * Restoring a chain backup (the JSONL `export` writes) over this device.
 *
 * Data safety first, in this order:
 * 1. The backup is validated whole by importing it into a throwaway store —
 *    a malformed line refuses before anything on disk moves.
 * 2. The current chain is parked aside (rule 10 spirit): a JSONL export of it
 *    under `exports/`, and the identity + database files renamed with a
 *    timestamp. Nothing is deleted; a restore is undoable with file moves.
 * 3. Only then does `importChain` fill a fresh, empty chain (its empty-chain
 *    guard is preserved — it is the thing being relied on).
 * 4. If the import still fails, the parked files move back.
 *
 * The restored chain keeps the backup's chain id. This device keeps its node
 * id; the peer token is kept only when the backup is this same chain,
 * otherwise a fresh token is minted so the old chain's peers are not silently
 * handed a different history under their token. The caller restarts the
 * daemon into the restored chain, like leaving does.
 */

export interface RestoreResult {
  readonly chainId: string;
  readonly imported: number;
  readonly skipped: number;
  /** JSONL export of the chain that was current before the restore. */
  readonly parkedBackup: string | null;
  readonly parkedIdentity: string | null;
  readonly parkedDatabase: string | null;
}

/** The chain id a backup names, when every line agrees on one. */
function backupChainId(path: string): string | null {
  const text = readFileSync(path, "utf8");
  let chain: string | null = null;
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    const parsed = JSON.parse(line) as { chain?: unknown };
    if (typeof parsed.chain !== "string" || parsed.chain.length === 0) return null;
    if (chain === null) chain = parsed.chain;
    else if (chain !== parsed.chain) {
      throw new Error("backup holds more than one chain; refusing to guess which to restore");
    }
  }
  return chain;
}

function freeName(dir: string, name: string, stamp: string): string {
  let candidate = join(dir, `${name}.restore-${stamp}`);
  let counter = 2;
  while (existsSync(candidate)) {
    candidate = join(dir, `${name}.restore-${stamp}-${String(counter)}`);
    counter += 1;
  }
  return candidate;
}

export async function restoreChainBackup(
  paths: RoanPaths,
  backupPath: string,
  current: { readonly store: EventStore; readonly identity: Identity } | null,
  now = Date.now(),
): Promise<RestoreResult> {
  if (!existsSync(backupPath)) {
    throw new Error(`no backup file at ${backupPath}`);
  }
  // 1. Validate the whole backup before touching disk.
  const probe = EventStore.open(":memory:");
  let counts: { imported: number; skipped: number };
  try {
    counts = importChain(probe, "restore-probe", backupPath);
  } finally {
    probe.close();
  }
  if (counts.imported === 0) {
    throw new Error("backup holds no events; refusing to replace the chain with an empty one");
  }
  const chainId = backupChainId(backupPath) ?? current?.identity.chainId ?? newIdentity().chainId;

  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  // 2. Park the current state aside: an export a person can re-import, plus
  // the raw identity/database files under timestamped names.
  let parkedBackup: string | null = null;
  if (current !== null) {
    parkedBackup = join(paths.home, "exports", `parked-before-restore-${stamp}.jsonl`);
    exportChain(current.store, current.identity.chainId, parkedBackup);
  }
  const existingIdentity = await loadIdentity(paths).catch(() => null);
  let parkedIdentity: string | null = null;
  let parkedDatabase: string | null = null;
  const parkedFiles: { from: string; to: string }[] = [];
  const park = (live: string, dir: string, name: string): string | null => {
    if (!existsSync(live)) return null;
    const target = freeName(dir, name, stamp);
    renameSync(live, target);
    parkedFiles.push({ from: live, to: target });
    return target;
  };
  try {
    // Database first: on a platform that refuses to rename an open file this
    // fails before the identity moves, so nothing is half-parked.
    for (const suffix of ["", "-wal", "-shm"]) {
      const parked = park(`${paths.database}${suffix}`, paths.state, `chain.db${suffix}`);
      if (suffix === "") parkedDatabase = parked;
    }
    parkedIdentity = park(paths.identityFile, paths.secrets, "identity.json");
  } catch (error) {
    for (const file of parkedFiles.reverse()) {
      if (existsSync(file.to)) renameSync(file.to, file.from);
    }
    throw new Error(
      `could not park the current chain aside (${error instanceof Error ? error.message : String(error)}); nothing was restored`,
    );
  }

  try {
    // 3. Fresh identity for the restored chain, then the guarded import.
    const identity: Identity = {
      nodeId: existingIdentity?.nodeId ?? current?.identity.nodeId ?? newIdentity().nodeId,
      chainId,
      token:
        existingIdentity !== null && existingIdentity.chainId === chainId
          ? existingIdentity.token
          : newIdentity().token,
      createdAt: existingIdentity?.createdAt ?? new Date(now).toISOString(),
    };
    await saveIdentity(paths, identity);
    const store = EventStore.open(paths.database);
    try {
      const result = importChain(store, chainId, backupPath);
      return {
        chainId,
        imported: result.imported,
        skipped: result.skipped,
        parkedBackup,
        parkedIdentity,
        parkedDatabase,
      };
    } finally {
      store.close();
    }
  } catch (error) {
    // 4. Roll back: the parked state goes home, the half-restored files go.
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${paths.database}${suffix}`, { force: true });
    rmSync(paths.identityFile, { force: true });
    for (const file of parkedFiles.reverse()) {
      if (existsSync(file.to)) renameSync(file.to, file.from);
    }
    throw error;
  }
}
