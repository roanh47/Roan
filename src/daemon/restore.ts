import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomicSync } from "../chain/atomic-file.js";
import { exportChain, importChain } from "../chain/export.js";
import { verifyBackup, writeExportManifest } from "./backup-verify.js";
import { EventStore } from "../chain/store.js";
import { loadIdentity, newIdentity, saveIdentity, type Identity } from "./identity.js";
import type { RoanPaths } from "./paths.js";

/**
 * Restoring a backup over this device: a bundle folder (chain + config +
 * manifest), a chain export with its sidecar manifest, or a legacy plain
 * JSONL export.
 *
 * Data safety first, in this order:
 * 1. The backup is verified whole — checksums and manifest facts when a
 *    manifest exists, chain structure always — and imported into a
 *    throwaway store. Any mismatch refuses before anything on disk moves.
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
  /** The config that was current, parked when the bundle brought its own. */
  readonly parkedConfig: string | null;
  readonly configRestored: boolean;
  /** How the backup proved itself: bundle / export manifest / legacy. */
  readonly verifiedKind: "bundle" | "export" | "legacy";
  readonly sessions: number;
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

/** Move parked files home, best-effort per file; returns what failed. */
function unpark(parkedFiles: readonly { from: string; to: string }[]): string[] {
  const problems: string[] = [];
  for (const file of [...parkedFiles].reverse()) {
    try {
      if (existsSync(file.to)) renameSync(file.to, file.from);
    } catch (error) {
      problems.push(
        `move ${file.to} back to ${file.from}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return problems;
}

function rollbackNote(problems: readonly string[]): string {
  return problems.length === 0
    ? ""
    : `; rollback also hit problems (parked files were left where they are, nothing was deleted): ${problems.join("; ")}`;
}

export async function restoreChainBackup(
  paths: RoanPaths,
  backupPath: string,
  current: { readonly store: EventStore; readonly identity: Identity } | null,
  now = Date.now(),
): Promise<RestoreResult> {
  // 1. Verify the whole backup before touching disk: manifest checksums
  // when present, chain structure always, then a probe import.
  const verified = verifyBackup(backupPath);
  const probe = EventStore.open(":memory:");
  let counts: { imported: number; skipped: number };
  try {
    counts = importChain(probe, "restore-probe", verified.chainPath);
  } finally {
    probe.close();
  }
  if (counts.imported === 0) {
    throw new Error("backup holds no events; refusing to replace the chain with an empty one");
  }
  const chainId = verified.chainId ?? current?.identity.chainId ?? newIdentity().chainId;

  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  // 2. Park the current state aside: an export a person can re-import, plus
  // the raw identity/database files under timestamped names.
  let parkedBackup: string | null = null;
  if (current !== null) {
    parkedBackup = join(paths.home, "exports", `parked-before-restore-${stamp}.jsonl`);
    exportChain(current.store, current.identity.chainId, parkedBackup);
    writeExportManifest(parkedBackup, current.identity.chainId, now);
  }
  const existingIdentity = await loadIdentity(paths).catch(() => null);
  let parkedIdentity: string | null = null;
  let parkedDatabase: string | null = null;
  let parkedConfig: string | null = null;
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
    // The bundle's config replaces the current one only after the current
    // one is parked beside it, under the same timestamp.
    if (verified.configPath !== null) {
      parkedConfig = park(paths.configFile, paths.home, "config.json");
    }
  } catch (error) {
    const rollbackProblems = unpark(parkedFiles);
    throw new Error(
      `could not park the current chain aside (${error instanceof Error ? error.message : String(error)}); nothing was restored` +
        rollbackNote(rollbackProblems),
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
      const result = importChain(store, chainId, verified.chainPath);
      if (verified.configPath !== null) {
        // Atomic, owner-only: the config carries the model key.
        writeFileAtomicSync(paths.configFile, readFileSync(verified.configPath));
      }
      return {
        chainId,
        imported: result.imported,
        skipped: result.skipped,
        parkedBackup,
        parkedIdentity,
        parkedDatabase,
        parkedConfig,
        configRestored: verified.configPath !== null,
        verifiedKind: verified.kind,
        sessions: verified.sessions,
      };
    } finally {
      store.close();
    }
  } catch (error) {
    // 4. Roll back: the parked state goes home, the half-restored files go.
    // Every step is best-effort and independent: one cleanup failure (a
    // config path under a non-directory throws ENOTDIR even with force)
    // must not strand the parked identity/database — that turned a failed
    // restore into a lost device identity.
    const problems: string[] = [];
    const attempt = (what: string, run: () => void): void => {
      try {
        run();
      } catch (rollbackError) {
        problems.push(`${what}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
      }
    };
    for (const suffix of ["", "-wal", "-shm"]) {
      attempt(`remove half-restored database${suffix}`, () =>
        rmSync(`${paths.database}${suffix}`, { force: true }),
      );
    }
    attempt("remove half-restored identity", () => rmSync(paths.identityFile, { force: true }));
    if (verified.configPath !== null) {
      attempt("remove half-restored config", () => rmSync(paths.configFile, { force: true }));
    }
    problems.push(...unpark(parkedFiles));
    if (problems.length > 0) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}${rollbackNote(problems)}`,
      );
    }
    throw error;
  }
}
