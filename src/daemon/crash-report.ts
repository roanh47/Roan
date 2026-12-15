import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { redact } from "../protocol/redact.js";
import { VERSION } from "../version.js";

/**
 * Local crash reports (ledger S37).
 *
 * Telemetry is deliberate-no (truth 1.4): nothing about a crash leaves
 * this device. What was missing is the record itself — an uncaught
 * exception used to be one log line in a ring buffer, gone on restart,
 * so "it crashed yesterday" had nothing to show. Now the last-resort
 * handlers write a small redacted report under `workspace/logs/crashes/`
 * (a local log under rule 9, never synced), keep the newest few, and the
 * Doctor screen names the latest. The owner can read or share the file;
 * Roan never sends it anywhere.
 *
 * Writes are synchronous: the uncaught path is about to exit, and an
 * async write would race the supervisor restart.
 */

export const CRASH_KEEP = 10;

export type CrashKind = "uncaught-exception" | "unhandled-rejection";

export interface CrashSummary {
  readonly at: string;
  readonly kind: CrashKind;
  readonly message: string;
  readonly file: string;
}

/** `workspace/logs/crashes`, beside the daemon and audit logs. */
export function crashDir(workspace: string): string {
  return join(workspace, "logs", "crashes");
}

function stamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

/**
 * Write one report; returns its path, or null when even that failed
 * (a full disk must not turn the crash handler into a second crash).
 */
export function writeCrashReport(
  workspace: string,
  kind: CrashKind,
  error: unknown,
  now: Date = new Date(),
): string | null {
  try {
    const dir = crashDir(workspace);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const message = redact(error instanceof Error ? error.message : String(error));
    const stack = error instanceof Error && typeof error.stack === "string"
      ? redact(error.stack).slice(0, 8_000)
      : null;
    const report = {
      at: now.toISOString(),
      kind,
      version: VERSION,
      platform: process.platform,
      arch: process.arch,
      message,
      stack,
    };
    const file = join(dir, `crash-${stamp(now)}-${kind}.json`);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
    prune(dir);
    return file;
  } catch {
    return null;
  }
}

function listReports(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.startsWith("crash-") && name.endsWith(".json"))
      .sort();
  } catch {
    return [];
  }
}

function prune(dir: string): void {
  const reports = listReports(dir);
  for (const name of reports.slice(0, Math.max(0, reports.length - CRASH_KEEP))) {
    try {
      unlinkSync(join(dir, name));
    } catch {
      // A report that will not delete is litter, not a failure.
    }
  }
}

/** The newest report on this device, or null when it never crashed. */
export function latestCrash(workspace: string): CrashSummary | null {
  const dir = crashDir(workspace);
  const reports = listReports(dir);
  const newest = reports[reports.length - 1];
  if (newest === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, newest), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    const at = record["at"];
    const kind = record["kind"];
    const message = record["message"];
    if (typeof at !== "string" || typeof message !== "string") return null;
    if (kind !== "uncaught-exception" && kind !== "unhandled-rejection") return null;
    return { at, kind, message, file: join(dir, newest) };
  } catch {
    return null;
  }
}

/** One Doctor line: the latest crash, or the honest none. */
export function crashDoctorLine(workspace: string): string {
  const latest = latestCrash(workspace);
  if (latest === null) return "crash: none recorded on this device";
  const kind = latest.kind === "uncaught-exception" ? "uncaught exception" : "unhandled rejection";
  return `crash: last ${kind} at ${latest.at} — ${latest.message} (report stays on this device)`;
}
