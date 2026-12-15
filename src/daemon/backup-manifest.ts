/**
 * Backup verification: what a backup claims to hold, checked against what
 * it actually holds, before anything is restored from it.
 *
 * Three shapes are accepted, newest first:
 * - a bundle directory (`chain.jsonl`, `config.json`, `manifest.json`),
 * - a chain export with a sidecar manifest (`chain-….jsonl.manifest.json`),
 * - a legacy plain JSONL export with no manifest at all.
 *
 * With a manifest, every listed file must match its recorded byte count and
 * SHA-256, and the chain inside must match the recorded chain id, event
 * count, head and session count. Without one, the chain is still verified
 * structurally (contiguous seqs, one chain, no duplicate ids) — a legacy
 * export is weaker proof, never an unchecked one. Any mismatch throws
 * naming the file and the field; nothing here repairs or guesses.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

export interface BackupFileEntry {
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface BackupManifest {
  readonly version: 1;
  readonly kind: "roan-backup";
  readonly createdAt: string;
  readonly chainId: string;
  readonly count: number;
  readonly head: number;
  readonly sessions: number;
  readonly files: readonly BackupFileEntry[];
}

export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function fileEntry(path: string, name: string): BackupFileEntry {
  const bytes = readFileSync(path);
  return { name, bytes: bytes.length, sha256: sha256Hex(bytes) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse and shape-check a manifest; throws naming the bad field. */
export function parseManifest(raw: string, where: string): BackupManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error(`backup manifest ${where} is not valid JSON; refusing to trust this backup`);
  }
  if (!isRecord(parsed)) throw new Error(`backup manifest ${where} is not an object`);
  if (parsed["version"] !== 1 || parsed["kind"] !== "roan-backup") {
    throw new Error(`backup manifest ${where} is not a version 1 roan-backup manifest`);
  }
  const text = (key: string): string => {
    const value = parsed[key];
    if (typeof value !== "string" || value.length === 0) {
      throw new Error(`backup manifest ${where}: ${key} must be a non-empty string`);
    }
    return value;
  };
  const count = (key: string): number => {
    const value = parsed[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      throw new Error(`backup manifest ${where}: ${key} must be a non-negative integer`);
    }
    return value;
  };
  const rawFiles = parsed["files"];
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    throw new Error(`backup manifest ${where}: files must be a non-empty list`);
  }
  const files: BackupFileEntry[] = rawFiles.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`backup manifest ${where}: files[${String(index)}] is not an object`);
    const name = entry["name"];
    const bytes = entry["bytes"];
    const sha256 = entry["sha256"];
    // A manifest may only name plain files beside itself — never a path out.
    // basename alone lets "." and ".." through (they are their own basename),
    // and a backslash is a separator on Windows even when parsed on POSIX.
    if (
      typeof name !== "string" ||
      name.length === 0 ||
      name === "." ||
      name === ".." ||
      name.includes("\\") ||
      name !== basename(name)
    ) {
      throw new Error(`backup manifest ${where}: files[${String(index)}].name must be a plain file name`);
    }
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) {
      throw new Error(`backup manifest ${where}: files[${String(index)}].bytes must be a non-negative integer`);
    }
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(`backup manifest ${where}: files[${String(index)}].sha256 must be 64 hex characters`);
    }
    return { name, bytes, sha256 };
  });
  const seen = new Set<string>();
  for (const file of files) {
    if (seen.has(file.name)) {
      throw new Error(`backup manifest ${where}: ${file.name} is listed more than once`);
    }
    seen.add(file.name);
  }
  return {
    version: 1,
    kind: "roan-backup",
    createdAt: text("createdAt"),
    chainId: text("chainId"),
    count: count("count"),
    head: count("head"),
    sessions: count("sessions"),
    files,
  };
}

