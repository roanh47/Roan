/**
 * Backup bundles: one folder per backup under `<home>/backups/`, holding
 * the chain as JSONL, the config as it stands, and a manifest with a
 * SHA-256 per file (see backup-manifest.ts).
 *
 * A bundle is built in a temp folder beside its final home, verified whole
 * by reading it back, and only then renamed into place — a crash leaves a
 * `.tmp` folder, never a half bundle that looks finished. The chain file
 * carries the env snapshots and the config carries the model key (rule 7),
 * so bundles are owner-only (0700 folder, 0600 files) and the screen says
 * so. Backups are local to this device: the schedule is synced, the files
 * are this machine's copy of the chain, and every device keeps its own.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { writeFileAtomicSync } from "../chain/atomic-file.js";
import { exportChain } from "../chain/export.js";
import type { EventStore } from "../chain/store.js";
import {
  fileEntry,
  parseManifest,
  type BackupManifest,
} from "./backup-manifest.js";
import {
  chainFileFacts,
  verifyBackup,
  type VerifiedBackup,
} from "./backup-verify.js";
import type { RoanPaths } from "./paths.js";

export interface BackupInfo {
  readonly path: string;
  readonly createdAt: string;
  readonly chainId: string;
  readonly count: number;
  readonly head: number;
  readonly sessions: number;
}

export function backupsDir(paths: RoanPaths): string {
  return join(paths.home, "backups");
}

function stamp(now: number): string {
  return new Date(now).toISOString().replace(/[:.]/g, "-");
}

function freeBundleName(dir: string, now: number): string {
  let candidate = join(dir, `backup-${stamp(now)}`);
  let counter = 2;
  while (existsSync(candidate)) {
    candidate = join(dir, `backup-${stamp(now)}-${String(counter)}`);
    counter += 1;
  }
  return candidate;
}

/**
 * Write a verified bundle of the current chain + config. Throws (leaving
 * the unfinished temp folder named in the message) when the result does
 * not verify — a backup that cannot be read back is not a backup.
 */
export function createBackupBundle(
  paths: RoanPaths,
  store: EventStore,
  chainId: string,
  now = Date.now(),
): BackupInfo {
  const dir = backupsDir(paths);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const finalPath = freeBundleName(dir, now);
  const tempPath = join(dir, `.${stamp(now)}.${String(process.pid)}.tmp`);
  mkdirSync(tempPath, { mode: 0o700 });
  try {
    const chainPath = join(tempPath, "chain.jsonl");
    const exported = exportChain(store, chainId, chainPath);
    chmodSync(chainPath, 0o600);
    const files = [fileEntry(chainPath, "chain.jsonl")];
    if (existsSync(paths.configFile)) {
      // A corrupt config is not backed up as if it were fine: refuse here,
      // where the owner can still fix it, not at restore time.
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(paths.configFile, "utf8")) as unknown;
      } catch {
        throw new Error(`config ${paths.configFile} is not valid JSON; refusing to back it up as-is`);
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error(`config ${paths.configFile} is not a JSON object; refusing to back it up as-is`);
      }
      const configPath = join(tempPath, "config.json");
      copyFileSync(paths.configFile, configPath);
      chmodSync(configPath, 0o600);
      files.push(fileEntry(configPath, "config.json"));
    }
    const facts = chainFileFacts(chainPath);
    if (facts.count !== exported.count || facts.head !== exported.head) {
      throw new Error("exported chain does not match the store it came from; refusing to bundle it");
    }
    const manifest: BackupManifest = {
      version: 1,
      kind: "roan-backup",
      createdAt: new Date(now).toISOString(),
      chainId,
      count: facts.count,
      head: facts.head,
      sessions: facts.sessions,
      files,
    };
    writeFileAtomicSync(join(tempPath, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const verified = verifyBackup(tempPath);
    renameSync(tempPath, finalPath);
    // And once more under its final name: what the owner will restore is
    // the thing that was checked.
    verifyBackup(finalPath);
    return {
      path: finalPath,
      createdAt: manifest.createdAt,
      chainId,
      count: verified.count,
      head: verified.head,
      sessions: verified.sessions,
    };
  } catch (error) {
    throw new Error(
      `backup failed (${error instanceof Error ? error.message : String(error)}); ` +
        `the unfinished bundle was left at ${tempPath} for inspection, nothing was overwritten`,
    );
  }
}

/** Bundles on this device, newest first, from their manifests alone. */
export function listBackups(paths: RoanPaths): BackupInfo[] {
  const dir = backupsDir(paths);
  if (!existsSync(dir)) return [];
  const out: BackupInfo[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.startsWith("backup-")) continue;
    const path = join(dir, name);
    try {
      if (!statSync(path).isDirectory()) continue;
      const manifest = parseManifest(readFileSync(join(path, "manifest.json"), "utf8"), join(path, "manifest.json"));
      out.push({
        path,
        createdAt: manifest.createdAt,
        chainId: manifest.chainId,
        count: manifest.count,
        head: manifest.head,
        sessions: manifest.sessions,
      });
    } catch {
      // A folder that does not read as a bundle is not listed as one; it
      // is also never pruned below — unknown folders are the owner's.
      continue;
    }
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

/**
 * Retention: keep the newest `keep` bundles, remove older ones. Only
 * folders that read as bundles are ever removed, and never the newest.
 */
export function pruneBackups(paths: RoanPaths, keep: number): string[] {
  const limit = Math.max(1, Math.floor(keep));
  const removed: string[] = [];
  for (const info of listBackups(paths).slice(limit)) {
    rmSync(info.path, { recursive: true, force: true });
    removed.push(info.path);
  }
  return removed;
}

/**
 * The newest bundle that verifies whole (optionally for one chain), or
 * null. Corrupt bundles are skipped, not trusted and not deleted.
 */
export function latestVerifiedBackup(
  paths: RoanPaths,
  chainId?: string,
): { info: BackupInfo; verified: VerifiedBackup } | null {
  for (const info of listBackups(paths)) {
    if (chainId !== undefined && info.chainId !== chainId) continue;
    try {
      return { info, verified: verifyBackup(info.path) };
    } catch {
      continue;
    }
  }
  return null;
}
