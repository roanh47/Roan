/**
 * The backup scheduler. It rides the cron runner's thirty-second tick
 * (see cron-runner.ts) rather than owning a second timer, and reads the
 * synced schedule from the live settings on every tick, so a change
 * made on another device applies here without a restart.
 *
 * No chain claim is made, unlike cron turns: a backup is this device's
 * own copy of the chain on this device's disk, so every awake device
 * makes its own. The newest bundle on disk is the last-run record —
 * no extra state file to lose or disagree with the bundles themselves.
 */
import {
  backupsDir,
  createBackupBundle,
  listBackups,
  pruneBackups,
  type BackupInfo,
} from "./backup-bundle.js";
import { backupDue, parseBackupSettings } from "./backup-settings.js";
import type { DaemonContext } from "./context.js";

export interface BackupStatus {
  readonly enabled: boolean;
  readonly schedule: string;
  readonly keep: number;
  readonly dir: string;
  readonly count: number;
  readonly latest: BackupInfo | null;
}

export interface BackupRunner {
  /** One scheduler tick; `now` is injectable for tests. */
  tickBackup: (now?: number) => Promise<BackupInfo | null>;
  /** Back up now, whatever the schedule says. */
  backupNow: (now?: number) => BackupInfo;
  status: () => BackupStatus;
}

export function createBackupRunner(ctx: DaemonContext): BackupRunner {
  let running = false;

  const settings = () => parseBackupSettings(ctx.settings.backup);

  const backupNow = (now = Date.now()): BackupInfo => {
    const current = ctx.session;
    if (current === null) throw new Error("no chain to back up yet");
    const info = createBackupBundle(ctx.paths, current.store, current.identity.chainId, now);
    const removed = pruneBackups(ctx.paths, settings().keep);
    ctx.log(
      `backup: wrote ${info.path} (${String(info.count)} events, head ${String(info.head)}, ` +
        `${String(info.sessions)} sessions, verified)` +
        (removed.length > 0 ? `; pruned ${String(removed.length)} older bundle(s)` : ""),
    );
    return info;
  };

  const tickBackup = async (now = Date.now()): Promise<BackupInfo | null> => {
    if (ctx.session === null || running) return null;
    const current = settings();
    const latest = listBackups(ctx.paths)[0] ?? null;
    const lastAt = latest === null ? null : Date.parse(latest.createdAt);
    if (!backupDue(current, Number.isNaN(lastAt) ? null : lastAt, now)) return null;
    running = true;
    try {
      return backupNow(now);
    } catch (error) {
      // A failed backup is loud in the log and retried next tick; it
      // must never take the daemon (or the cron tick it rides) down.
      ctx.log(`backup: FAILED — ${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      running = false;
    }
  };

  const status = (): BackupStatus => {
    const current = settings();
    const bundles = listBackups(ctx.paths);
    return {
      enabled: current.enabled,
      schedule: current.schedule,
      keep: current.keep,
      dir: backupsDir(ctx.paths),
      count: bundles.length,
      latest: bundles[0] ?? null,
    };
  };

  return { tickBackup, backupNow, status };
}
