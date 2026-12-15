import { promises as fs } from "node:fs";
import { writeFileAtomic } from "../chain/atomic-file.js";
import { join } from "node:path";
import { formatOnce, nextRunAt, parseSchedule, type Schedule } from "./schedule.js";

/**
 * Scheduled turns.
 *
 * A job is a prompt plus a rhythm, kept in `cron.json` next to the rest of the
 * agent so it travels with the chain. Each device runs the jobs it knows about;
 * the one that is awake does the work and the answer lands in the chain like any
 * other turn — which is what makes "while my laptop is off" work without a
 * cloud: the desktop keeps the schedule.
 *
 * Two rhythm spellings are accepted. `schedule` is the current one and speaks
 * the same language as the panel in the app (`every 30m`, `daily 07:30`,
 * `weekdays 07:30`, `weekly mon 07:30`, `once 2026-12-20 07:30`, `in 2h`);
 * `every` is the older bare interval (`30m`, `2h`, `1d`) and still works so
 * a file written before `schedule` existed keeps firing. Wall-clock forms
 * are local to the device that fires them; see schedule.ts.
 *
 * A one-shot (`once`, or `in` once anchored) fires a single time and then
 * disables itself: the runner flips `enabled` to false in this file after
 * firing, and the claim event in the chain keeps a second device whose
 * copy of the file still says enabled from firing it again. To run it
 * again, give it a new moment.
 */
export interface CronJob {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  /**
   * Older spelling: a bare interval such as `30m`, `2h`, `1d`. Ignored when
   * `schedule` is present, so a migrated job has exactly one meaning.
   */
  readonly every?: string;
  /** `every 30m`, `daily 07:30`, `weekly mon 07:30`, `once …`, `in 2h` — see `parseSchedule`. */
  readonly schedule?: string;
  readonly enabled?: boolean;
}

export interface CronState {
  readonly jobs: readonly CronJob[];
}

export function parseInterval(value: string): number | null {
  const match = /^(\d+)(s|m|h|d)$/.exec(value.trim());
  if (match === null) return null;
  const amount = Number(match[1]);
  const unit = match[2];
  const factor = unit === "s" ? 1000 : unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
  return amount * factor;
}

/** The parsed `schedule` of a job, or null when it has none or it is unreadable. */
export function jobSchedule(job: CronJob): Schedule | null {
  return typeof job.schedule === "string" ? parseSchedule(job.schedule) : null;
}

/**
 * Jobs that name a `schedule` nobody can parse.
 *
 * They are skipped rather than guessed at: a daily job misread as an hourly one
 * would answer four times a day, and a typo must not turn into a rhythm. The
 * daemon logs these once; `dueJobs` keeps quiet so the fold stays pure.
 */
export function unparseableSchedule(jobs: readonly CronJob[]): CronJob[] {
  return jobs.filter((job) => typeof job.schedule === "string" && parseSchedule(job.schedule) === null);
}

/**
 * Why a job list from the app cannot be saved, or null when it can. Saving
 * used to accept anything and `loadCron` then silently dropped the broken
 * rows, so a schedule could vanish between the screen and the file with no
 * word to the owner. The save path now refuses what the load path would drop.
 */
export function cronJobsProblem(jobs: unknown): string | null {
  if (!Array.isArray(jobs)) return "jobs must be a list";
  for (const job of jobs as unknown[]) {
    if (typeof job !== "object" || job === null) return "every job must be an object";
    const row = job as Record<string, unknown>;
    if (typeof row["id"] !== "string" || row["id"].trim().length === 0) return "every job needs an id";
    if (typeof row["title"] !== "string" || row["title"].trim().length === 0) {
      return `job "${String(row["id"])}" needs a title`;
    }
    if (typeof row["prompt"] !== "string" || row["prompt"].trim().length === 0) {
      return `job "${String(row["id"])}" needs a prompt`;
    }
    const schedule = typeof row["schedule"] === "string" ? row["schedule"] : undefined;
    const every = typeof row["every"] === "string" ? row["every"] : undefined;
    if (schedule === undefined && every === undefined) {
      return `job "${String(row["id"])}" needs a schedule`;
    }
    if (schedule !== undefined && parseSchedule(schedule) === null) {
      return `job "${String(row["id"])}" has a schedule nobody can read: "${schedule}"`;
    }
    if (schedule === undefined && every !== undefined && parseInterval(every) === null) {
      return `job "${String(row["id"])}" has an interval nobody can read: "${every}"`;
    }
  }
  return null;
}

export async function loadCron(home: string): Promise<CronJob[]> {
  try {
    const raw = await fs.readFile(join(home, "cron.json"), "utf8");
    const parsed = JSON.parse(raw) as CronState;
    if (!Array.isArray(parsed.jobs)) return [];
    return parsed.jobs.filter(
      (job): job is CronJob =>
        typeof job?.id === "string" &&
        typeof job?.title === "string" &&
        typeof job?.prompt === "string" &&
        (typeof job?.schedule === "string" || typeof job?.every === "string"),
    );
  } catch {
    return [];
  }
}

/** Writes the job list back to `cron.json`, the file that travels. */
export async function saveCron(home: string, jobs: readonly CronJob[]): Promise<void> {
  // Atomic: a crash mid-save must not leave a torn schedule that the
  // loader then reads as "no jobs".
  await writeFileAtomic(join(home, "cron.json"), `${JSON.stringify({ jobs }, null, 2)}\n`, 0o644);
}

/**
 * Anchors every relative one-shot (`in 2h`) to the absolute `once …` moment
 * it means from `now`, rounded up to the next whole minute (the stored
 * form has minute granularity, and rounding down would fire early).
 *
 * This runs when a job is saved in the app and on the scheduler's first
 * tick over a hand-edited file, so the stored spec is always absolute: a
 * restart, a toggle, or a second device adopting the file can never
 * re-anchor the delay to a later moment. Jobs already spelled `once` are
 * returned untouched, which is what makes re-saving the whole list safe.
 */
export function anchorRelative(
  jobs: readonly CronJob[],
  now: number,
): { jobs: CronJob[]; changed: boolean } {
  let changed = false;
  const anchored = jobs.map((job) => {
    const schedule = jobSchedule(job);
    if (schedule === null || schedule.kind !== "in") return job;
    changed = true;
    const at = Math.ceil((now + schedule.minutes * 60_000) / 60_000) * 60_000;
    return { ...job, schedule: formatOnce(at) };
  });
  return { jobs: anchored, changed };
}

/** The same list with one job switched off; the one-shot self-disable. */
export function disableJob(jobs: readonly CronJob[], id: string): CronJob[] {
  return jobs.map((job) => (job.id === id ? { ...job, enabled: false } : job));
}

/**
 * Which jobs are due, given when each last ran.
 *
 * A repeating job that never ran is due: a newly added job should do its
 * work now rather than wait a day for its first daily slot. After that the
 * schedule governs. A one-shot is the exception — it waits for its moment
 * (then catches up if the moment passed while everything was off) and
 * fires exactly once. A job whose rhythm cannot be read never runs — the
 * caller reports it.
 */
export function dueJobs(
  jobs: readonly CronJob[],
  lastRun: ReadonlyMap<string, number>,
  now: number,
): CronJob[] {
  const due: CronJob[] = [];
  for (const job of jobs) {
    if (job.enabled === false) continue;
    const previous = lastRun.get(job.id);
    if (typeof job.schedule === "string") {
      const schedule = parseSchedule(job.schedule);
      if (schedule === null) continue;
      if (schedule.kind === "once") {
        // Due at its moment, and as a catch-up when the moment passed
        // while every device was off. A claim at or after the moment
        // means it already fired — the file's `enabled` flag may lag on
        // another device, the chain claim does not — so it never refires.
        // A claim from before the moment (the id was reused for a new
        // one-shot) does not spend it.
        if (now >= schedule.at && (previous === undefined || previous < schedule.at)) {
          due.push(job);
        }
        continue;
      }
      if (schedule.kind === "in") {
        // Unanchored: the caller anchors first (`anchorRelative`), so a
        // relative spec reaching here has no moment to be due at yet.
        continue;
      }
      if (previous === undefined) {
        // A newly added repeating job does its work now rather than
        // waiting for its first slot; the schedule governs from then on.
        due.push(job);
        continue;
      }
      // The first firing strictly after the last run is the moment this
      // job became due; the wall-clock forms handle DST for us.
      const next = nextRunAt(schedule, previous);
      if (next !== null && now >= next) due.push(job);
      continue;
    }
    if (typeof job.every === "string" && parseInterval(job.every) !== null) {
      if (previous === undefined) {
        due.push(job);
        continue;
      }
      const interval = parseInterval(job.every);
      if (interval !== null && now - previous >= interval) due.push(job);
    }
  }
  return due;
}
