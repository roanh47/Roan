/**
 * Verifying a backup whole, before anything is restored from it: checksums
 * and manifest facts against the files on disk, and the chain inside
 * structurally (contiguous seqs, one chain, no duplicate ids). See
 * backup-manifest.ts for the three accepted shapes.
 *
 * Verification ends with a probe import into a throwaway store, so
 * "verified" means restorable by this build: a chain that is structurally
 * fine but crosses a store bound (an out-of-range timestamp, an over-long
 * id, a non-token type) fails here, where recovery can still skip to an
 * older bundle, not halfway through a restore.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { writeFileAtomicSync } from "../chain/atomic-file.js";
import { importChain } from "../chain/export.js";
import { readSessions } from "../chain/sessions.js";
import { EventStore, type Event } from "../chain/store.js";
import { verifyChain } from "../chain/verify.js";
import {
  fileEntry,
  parseManifest,
  type BackupManifest,
} from "./backup-manifest.js";

export interface VerifiedBackup {
  readonly kind: "bundle" | "export" | "legacy";
  /** The path the owner named: bundle directory or chain file. */
  readonly path: string;
  readonly chainPath: string;
  readonly configPath: string | null;
  readonly manifest: BackupManifest | null;
  readonly chainId: string | null;
  readonly count: number;
  readonly head: number;
  readonly sessions: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The chain inside a JSONL file, structurally verified. Throws on defects. */
export function chainFileFacts(chainPath: string): { chainId: string | null; count: number; head: number; sessions: number } {
  const text = readFileSync(chainPath, "utf8");
  const events: Event[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").replace(/^\uFEFF/, "");
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      throw new Error(`backup chain ${chainPath} line ${String(index + 1)}: malformed JSON`);
    }
    events.push(parsed as Event);
  }
  if (events.length === 0) {
    throw new Error(`backup ${chainPath} holds no events; refusing to treat an empty file as a chain`);
  }
  const report = verifyChain(events);
  if (!report.ok) {
    const first = report.problems[0];
    throw new Error(
      `backup chain ${chainPath} failed verification: ${first?.code ?? "unknown"} at seq ${String(first?.seq ?? 0)}` +
        ` (${String(report.problems.length)} problem${report.problems.length === 1 ? "" : "s"})`,
    );
  }
  return {
    chainId: report.chain.length > 0 ? report.chain : null,
    count: report.count,
    head: report.head,
    sessions: readSessions(events).all.length,
  };
}

function checkConfigFile(configPath: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
  } catch {
    throw new Error(`backup config ${configPath} is not valid JSON; refusing to restore it`);
  }
  if (!isRecord(parsed)) throw new Error(`backup config ${configPath} is not a JSON object; refusing to restore it`);
}

function checkAgainstManifest(
  manifest: BackupManifest,
  dir: string,
  chainName: string,
  facts: { chainId: string | null; count: number; head: number; sessions: number },
): string | null {
  let configPath: string | null = null;
  for (const entry of manifest.files) {
    const file = join(dir, entry.name);
    if (!existsSync(file)) throw new Error(`backup is missing ${entry.name}, which its manifest lists`);
    if (!statSync(file).isFile()) throw new Error(`backup file ${entry.name} is not a file; refusing`);
    const actual = fileEntry(file, entry.name);
    if (actual.bytes !== entry.bytes) {
      throw new Error(`backup file ${entry.name} is ${String(actual.bytes)} bytes, manifest says ${String(entry.bytes)}; refusing a truncated or padded backup`);
    }
    if (actual.sha256 !== entry.sha256) {
      throw new Error(`backup file ${entry.name} checksum mismatch (sha256 ${actual.sha256.slice(0, 12)}…, manifest ${entry.sha256.slice(0, 12)}…); refusing a changed backup`);
    }
    if (entry.name === "config.json") configPath = file;
  }
  if (!manifest.files.some((entry) => entry.name === chainName)) {
    throw new Error(`backup manifest does not list its chain file ${chainName}`);
  }
  if (facts.chainId !== manifest.chainId) {
    throw new Error(`backup chain id ${facts.chainId ?? "(none)"} does not match manifest chain id ${manifest.chainId}`);
  }
  if (facts.count !== manifest.count || facts.head !== manifest.head || facts.sessions !== manifest.sessions) {
    throw new Error(
      `backup holds ${String(facts.count)} events / head ${String(facts.head)} / ${String(facts.sessions)} sessions, ` +
        `manifest says ${String(manifest.count)} / ${String(manifest.head)} / ${String(manifest.sessions)}; refusing`,
    );
  }
  if (configPath !== null) checkConfigFile(configPath);
  return configPath;
}

/**
 * Verify a backup at `path` (bundle directory or chain file) whole, before
 * anything on disk moves. Throws with the reason on any mismatch.
 */
/** Probe-import the chain whole; a verified backup is a restorable one. */
function probeImport(chainPath: string, expectedCount: number): void {
  const probe = EventStore.open(":memory:");
  try {
    const { imported } = importChain(probe, "verify-probe", chainPath);
    if (imported !== expectedCount) {
      throw new Error(`probe import kept ${String(imported)} of ${String(expectedCount)} events`);
    }
  } catch (error) {
    throw new Error(
      `backup chain ${chainPath} cannot be restored by this build: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    probe.close();
  }
}

export function verifyBackup(path: string): VerifiedBackup {
  if (!existsSync(path)) throw new Error(`no backup file or folder at ${path}`);
  if (statSync(path).isDirectory()) {
    const manifestPath = join(path, "manifest.json");
    if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) throw new Error(`backup folder ${path} has no manifest.json; refusing to guess its contents`);
    const manifest = parseManifest(readFileSync(manifestPath, "utf8"), manifestPath);
    const chainPath = join(path, "chain.jsonl");
    if (!existsSync(chainPath) || !statSync(chainPath).isFile()) throw new Error(`backup folder ${path} has no chain.jsonl`);
    const facts = chainFileFacts(chainPath);
    const configPath = checkAgainstManifest(manifest, path, "chain.jsonl", facts);
    probeImport(chainPath, facts.count);
    return { kind: "bundle", path, chainPath, configPath, manifest, ...facts };
  }
  if (!statSync(path).isFile()) throw new Error(`backup at ${path} is not a file or folder; refusing`);
  const facts = chainFileFacts(path);
  const sidecar = `${path}.manifest.json`;
  if (existsSync(sidecar)) {
    const manifest = parseManifest(readFileSync(sidecar, "utf8"), sidecar);
    checkAgainstManifest(manifest, dirname(path), basename(path), facts);
    probeImport(path, facts.count);
    return { kind: "export", path, chainPath: path, configPath: null, manifest, ...facts };
  }
  probeImport(path, facts.count);
  return { kind: "legacy", path, chainPath: path, configPath: null, manifest: null, ...facts };
}

/**
 * Write the sidecar manifest for a chain export that is already on disk,
 * then verify the pair by reading it back. Returns the manifest path.
 */
export function writeExportManifest(chainPath: string, chainId: string, now = Date.now()): string {
  const facts = chainFileFacts(chainPath);
  if (facts.chainId !== null && facts.chainId !== chainId) {
    throw new Error(`export ${chainPath} holds chain ${facts.chainId}, not ${chainId}; refusing to manifest it`);
  }
  const manifest: BackupManifest = {
    version: 1,
    kind: "roan-backup",
    createdAt: new Date(now).toISOString(),
    chainId,
    count: facts.count,
    head: facts.head,
    sessions: facts.sessions,
    files: [fileEntry(chainPath, basename(chainPath))],
  };
  const sidecar = `${chainPath}.manifest.json`;
  writeFileAtomicSync(sidecar, `${JSON.stringify(manifest, null, 2)}\n`);
  verifyBackup(chainPath);
  return sidecar;
}
