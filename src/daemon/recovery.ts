/**
 * Corrupted-store recovery, run at boot before anything trusts the disk.
 *
 * The rule is never silent empty: a chain database or config that does
 * not read whole is quarantined (moved aside under `state/quarantine/`,
 * never deleted), recovered from the newest verified backup bundle or
 * manifested export for the same chain when one exists, and otherwise
 * the daemon refuses to start with guidance naming the quarantine and
 * the two ways back — put a verified bundle in `backups/` and restart,
 * or rejoin from a peer invite (peer resync) after parking the identity.
 * Starting on an empty chain under the old identity would be the one
 * outcome that loses the history for good.
 *
 * Partial writes are swept too: temp files an atomic write left behind
 * are quarantined, so a crash mid-write is visible, not litter.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
} from "node:fs";
import { basename, join } from "node:path";
import { importChain } from "../chain/export.js";
import { EventStore } from "../chain/store.js";
import { verifyStore } from "../chain/verify.js";
import { latestVerifiedBackup } from "./backup-bundle.js";
import { verifyBackup, type VerifiedBackup } from "./backup-verify.js";
import type { Identity } from "./identity.js";
import type { RoanPaths } from "./paths.js";

export interface RecoveryReport {
  readonly quarantined: string[];
  readonly recoveredChainFrom: string | null;
  readonly recoveredConfigFrom: string | null;
}

type Log = (message: string) => void;

function stamp(now: number): string {
  return new Date(now).toISOString().replace(/[:.]/g, "-");
}

function quarantineDir(paths: RoanPaths, now: number): string {
  const dir = join(paths.state, "quarantine", stamp(now));
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function quarantineFile(paths: RoanPaths, file: string, now: number, moved: string[]): string {
  const dir = quarantineDir(paths, now);
  let target = join(dir, basename(file));
  let counter = 2;
  while (existsSync(target)) {
    target = join(dir, `${basename(file)}-${String(counter)}`);
    counter += 1;
  }
  renameSync(file, target);
  moved.push(target);
  return target;
}

/** Temp files from atomic writes, plus unfinished bundle folders. */
const PARTIAL = /(^|\.)\d+\.[0-9a-f]{6}\.tmp$|^\..*\.tmp$/;

export function sweepPartialWrites(paths: RoanPaths, log: Log, now = Date.now()): string[] {
  const moved: string[] = [];
  for (const dir of [paths.home, paths.state, join(paths.home, "exports"), join(paths.home, "backups")]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!PARTIAL.test(name)) continue;
      const target = quarantineFile(paths, join(dir, name), now, moved);
      log(`recovery: quarantined partial write ${join(dir, name)} -> ${target}`);
    }
  }
  return moved;
}

/** Newest verified recovery source for a chain: bundle, then manifested export. */
function recoverySource(paths: RoanPaths, chainId: string): VerifiedBackup | null {
  const bundle = latestVerifiedBackup(paths, chainId);
  if (bundle !== null) return bundle.verified;
  const exports = join(paths.home, "exports");
  if (!existsSync(exports)) return null;
  const candidates = readdirSync(exports)
    .filter((name) => name.endsWith(".jsonl") && existsSync(join(exports, `${name}.manifest.json`)))
    .map((name) => join(exports, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const candidate of candidates) {
    try {
      const verified = verifyBackup(candidate);
      if (verified.chainId === chainId) return verified;
    } catch {
      continue;
    }
  }
  return null;
}

export function recoveryGuidance(paths: RoanPaths, problem: string, quarantined: string[]): Error {
  return new Error(
    `recovery: ${problem}. ` +
      (quarantined.length > 0 ? `The damaged files were quarantined, not deleted: ${quarantined.join(", ")}. ` : "") +
      `Roan will not start on an empty chain and pretend nothing happened. To recover: ` +
      `copy a verified backup bundle into ${join(paths.home, "backups")} and restart (it is picked up automatically), ` +
      `or park ${paths.identityFile} aside and rejoin from a peer invite so the chain resyncs from another device.`,
  );
}

function importRecovery(
  paths: RoanPaths,
  source: VerifiedBackup,
  chainId: string,
  now: number,
  quarantined: string[],
): EventStore {
  const store = EventStore.open(paths.database);
  try {
    const result = importChain(store, chainId, source.chainPath);
    const report = verifyStore(store, chainId);
    if (!report.ok || result.imported !== source.count) {
      throw new Error(`recovered chain from ${source.path} did not verify after import`);
    }
    return store;
  } catch (error) {
    store.close();
    // The half-recovered database must not stay at the live path: a
    // partial chain is contiguous and would read as healthy next boot,
    // silently replacing the real history with a prefix of the backup.
    // Quarantine it (the backup source is untouched) so the next boot
    // retries recovery instead of trusting the prefix.
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = `${paths.database}${suffix}`;
      if (existsSync(file)) quarantineFile(paths, file, now, quarantined);
    }
    throw error;
  }
}

/**
 * Open the chain store, recovering it when it is missing, truncated or
 * corrupt. `identity` null is a fresh device: an empty store is honest.
 */
export function openStoreWithRecovery(
  paths: RoanPaths,
  identity: Identity | null,
  log: Log,
  now = Date.now(),
): { store: EventStore; report: RecoveryReport } {
  const quarantined: string[] = [];
  const report = (recoveredChainFrom: string | null): RecoveryReport => ({
    quarantined,
    recoveredChainFrom,
    recoveredConfigFrom: null,
  });
  const recover = (problem: string): { store: EventStore; report: RecoveryReport } => {
    if (identity === null) throw recoveryGuidance(paths, problem, quarantined);
    const source = recoverySource(paths, identity.chainId);
    if (source === null) throw recoveryGuidance(paths, `${problem}, and no verified backup for this chain exists on this device`, quarantined);
    const store = importRecovery(paths, source, identity.chainId, now, quarantined);
    log(`recovery: ${problem}; chain restored from verified backup ${source.path} (${String(source.count)} events)`);
    return { store, report: report(source.path) };
  };

  if (!existsSync(paths.database)) {
    if (identity === null) return { store: EventStore.open(paths.database), report: report(null) };
    return recover(`identity exists for chain ${identity.chainId} but state/chain.db is missing`);
  }
  if (statSync(paths.database).size === 0 && identity !== null) {
    quarantineFile(paths, paths.database, now, quarantined);
    return recover("state/chain.db is zero bytes (truncated)");
  }
  let store: EventStore;
  try {
    store = EventStore.open(paths.database);
  } catch (error) {
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = `${paths.database}${suffix}`;
      if (existsSync(file)) quarantineFile(paths, file, now, quarantined);
    }
    return recover(`state/chain.db could not be opened (${error instanceof Error ? error.message : String(error)})`);
  }
  const problems: string[] = [];
  try {
    problems.push(...store.integrity());
    if (identity !== null) {
      const check = verifyStore(store, identity.chainId);
      for (const problem of check.problems) problems.push(`${problem.code} at seq ${String(problem.seq)}`);
      // An empty database under an identity that has a verified backup
      // with events is a lost chain, not a fresh one.
      if (check.count === 0) {
        const source = recoverySource(paths, identity.chainId);
        if (source !== null && source.count > 0) problems.push("chain is empty but a verified backup holds events");
      }
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  if (problems.length === 0) return { store, report: report(null) };
  store.close();
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = `${paths.database}${suffix}`;
    if (existsSync(file)) quarantineFile(paths, file, now, quarantined);
  }
  return recover(`state/chain.db is corrupt (${problems.slice(0, 3).join("; ")})`);
}

