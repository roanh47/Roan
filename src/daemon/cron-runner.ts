import { randomUUID } from "node:crypto";
import { readSessions } from "../chain/sessions.js";
import { anchorRelative, disableJob, dueJobs, jobSchedule, loadCron, saveCron, unparseableSchedule } from "../cron/jobs.js";
import { isOneShot } from "../cron/schedule.js";
import type { DaemonContext } from "./context.js";

/** What scheduled turns need from the turn module. */
export interface CronDeps {
  startSession: (title?: string) => string | null;
  runMessage: (text: string, wanted?: string) => Promise<void>;
  /**
   * The backup scheduler rides this tick instead of owning a timer.
   * It runs even when no cron job exists, and its failure never
   * blocks a scheduled turn.
   */
  backupTick?: () => Promise<unknown>;
}

/** The thirty-second schedule tick. */
export interface CronRunner {
  /** Runs due jobs now, then ticks every thirty seconds. */
  startCron: () => Promise<void>;
  /** One tick, for tests and for a caller that owns its own timer. */
  tickCron: () => Promise<void>;
}

/**
 * Scheduled turns. The schedule file is part of the agent and travels with
 * the chain; so does the record of when a job last fired. A firing is
 * claimed by appending a `cron_job` event before the turn runs, and every
 * device folds those claims into its last-run view — so two awake machines
 * do not both run the 07:30 job. The claim is not a lock: two nodes
 * partitioned from each other can still both fire, and the chain then shows
 * both claims honestly instead of hiding one.
 */
export function createCronRunner(ctx: DaemonContext, deps: CronDeps): CronRunner {
  let cronTimer: NodeJS.Timeout | null = null;
  /** A bad schedule is reported once, not every thirty seconds. */
  const warnedSchedules = new Set<string>();

  /** When each job last fired, folded from the chain's claim events. */
  const lastRunFromChain = (): Map<string, number> => {
    const lastRun = new Map<string, number>();
    if (ctx.session === null) return lastRun;
    const current = ctx.session;
    for (const event of current.store.read(current.identity.chainId, 1, 100_000)) {
      if (event.type !== "cron_job") continue;
      const data = event.data as { jobId?: unknown; firedAt?: unknown } | null;
      if (typeof data?.jobId !== "string" || typeof data.firedAt !== "number") continue;
      const known = lastRun.get(data.jobId) ?? 0;
      if (data.firedAt > known) lastRun.set(data.jobId, data.firedAt);
    }
    return lastRun;
  };

  const tickCron = async (): Promise<void> => {
    if (ctx.session === null) return;
    await deps.backupTick?.().catch((error: unknown) => ctx.log("backup: " + String(error)));
    const current = ctx.session;
    const loaded = await loadCron(ctx.paths.home);
    if (loaded.length === 0) return;
    // A hand-edited `in 2h` is anchored to an absolute `once …` the first
    // time a scheduler sees it, and the anchored file is what travels:
    // no restart or second device can push the moment later.
    const { jobs, changed } = anchorRelative(loaded, Date.now());
    if (changed) await saveCron(ctx.paths.home, jobs).catch(() => undefined);
    // A `schedule` that does not parse is skipped, never rounded to a
    // near-enough rhythm: one line says which job and why, once.
    for (const job of unparseableSchedule(jobs)) {
      if (warnedSchedules.has(job.id)) continue;
      warnedSchedules.add(job.id);
      ctx.log(`cron: skipping "${job.title}" — cannot parse schedule "${job.schedule ?? ""}"`);
    }
    const due = dueJobs(jobs, lastRunFromChain(), Date.now());
    for (const job of due) {
      // Claim before running: the event is what other awake nodes fold, so
      // the window where both fire is one replication hop, not a schedule.
      current.store.append(current.identity.chainId, {
        id: randomUUID(),
        node: current.identity.nodeId,
        type: "cron_job",
        data: { jobId: job.id, title: job.title, firedAt: Date.now() },
      });
      const existing = readSessions(current.store.read(current.identity.chainId, 1, 100_000)).sessions.find(
        (entry) => entry.title === job.title,
      );
      const target = existing?.id ?? deps.startSession(job.title);
      if (target === null || target === undefined) continue;
      ctx.log(`cron: running "${job.title}"`);
      await deps.runMessage(job.prompt, target);
      // A one-shot switches itself off after firing, in the file the
      // panel shows. The claim above is the cross-device guard; this is
      // the visible state. Re-read first so a job added while this one
      // ran is not clobbered by the list from before the turn.
      const schedule = jobSchedule(job);
      if (schedule !== null && isOneShot(schedule)) {
        const currentJobs = await loadCron(ctx.paths.home);
        await saveCron(ctx.paths.home, disableJob(currentJobs, job.id)).catch(() => undefined);
        ctx.log(`cron: "${job.title}" was a one-shot and is now off`);
      }
    }
  };

  const startCron = async (): Promise<void> => {
    if (ctx.session === null) return;
    await tickCron().catch((error: unknown) => ctx.log("cron: " + String(error)));
    if (cronTimer !== null) return;
    cronTimer = setInterval(() => {
      void tickCron().catch((error: unknown) => ctx.log("cron: " + String(error)));
    }, 30_000);
    cronTimer.unref();
  };

  return { startCron, tickCron };
}
