/**
 * The backup schedule: a synced setting (rule 9), so turning backups on
 * or changing the rhythm on the phone holds on the PC and the server.
 * The bundles themselves are local to each device — every device backs
 * up its own copy of the chain, which is the center-less point: no
 * machine is the one whose disk the history depends on.
 *
 * The rhythm speaks the cron language (`daily 03:30`, `weekly sun 03:30`,
 * `every 24h` — see src/cron/schedule.ts), repeating forms only: a
 * one-shot backup schedule would protect exactly once.
 */
import { nextRunAt, parseSchedule } from "../cron/schedule.js";

export interface BackupSettings {
  readonly enabled: boolean;
  /** A repeating schedule spec, e.g. `daily 03:30`. */
  readonly schedule: string;
  /** How many bundles this device keeps; older ones are pruned. */
  readonly keep: number;
}

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = {
  enabled: true,
  schedule: "daily 03:30",
  keep: 7,
};

export const BACKUP_KEEP_MAX = 100;

/** Why a schedule cannot be a backup rhythm, or null when it can. */
export function backupScheduleProblem(schedule: unknown): string | null {
  if (typeof schedule !== "string" || schedule.trim().length === 0) {
    return "backup schedule must be a string like \"daily 03:30\"";
  }
  const parsed = parseSchedule(schedule);
  if (parsed === null) return `backup schedule "${schedule}" cannot be read`;
  if (parsed.kind === "once" || parsed.kind === "in") {
    return "backup schedule must repeat (daily, weekly, every …), not fire once";
  }
  return null;
}

/** Read a hand-edited or chain-carried value; bad fields fall back. */
export function parseBackupSettings(raw: unknown): BackupSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return DEFAULT_BACKUP_SETTINGS;
  }
  const record = raw as Record<string, unknown>;
  const keep = record["keep"];
  return {
    // Only a literal false turns backups off; a typo must not silently
    // stop the one copy that would have saved the chain.
    enabled: record["enabled"] !== false,
    schedule:
      backupScheduleProblem(record["schedule"]) === null
        ? (record["schedule"] as string).trim()
        : DEFAULT_BACKUP_SETTINGS.schedule,
    keep:
      typeof keep === "number" && Number.isSafeInteger(keep) && keep >= 1 && keep <= BACKUP_KEEP_MAX
        ? keep
        : DEFAULT_BACKUP_SETTINGS.keep,
  };
}

/** Validate an untrusted patch from the app; throws naming the field. */
export function parseBackupPatch(raw: unknown): Partial<BackupSettings> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("setting backup must be an object");
  }
  const patch: { enabled?: boolean; schedule?: string; keep?: number } = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === "enabled") {
      if (typeof value !== "boolean") throw new Error("backup.enabled must be true or false");
      patch.enabled = value;
    } else if (key === "schedule") {
      const problem = backupScheduleProblem(value);
      if (problem !== null) throw new Error(problem);
      patch.schedule = (value as string).trim();
    } else if (key === "keep") {
      if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < 1 ||
        value > BACKUP_KEEP_MAX
      ) {
        throw new Error(`backup.keep must be a whole number from 1 to ${String(BACKUP_KEEP_MAX)}`);
      }
      patch.keep = value;
    } else {
      throw new Error(`unknown backup setting: ${key}`);
    }
  }
  return patch;
}

/**
 * Is a backup due at `now`, given when the newest bundle on this device
 * was made? No bundle yet is due at once — a fresh device protects
 * itself on its first tick, not at the next 03:30. A device that was
 * off past its slot catches up with one backup, not one per missed day.
 */
export function backupDue(
  settings: BackupSettings,
  lastBackupAt: number | null,
  now: number,
): boolean {
  if (!settings.enabled) return false;
  if (lastBackupAt === null) return true;
  const parsed = parseSchedule(settings.schedule);
  if (parsed === null || parsed.kind === "once" || parsed.kind === "in") return false;
  const next = nextRunAt(parsed, lastBackupAt);
  return next !== null && now >= next;
}
