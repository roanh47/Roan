import { readFile as readFileAsync, writeFile as writeFileAsync } from "node:fs/promises";
import { join } from "node:path";
import { readSessions } from "../chain/sessions.js";
import { dueJobs, loadCron, unparseableSchedule } from "../cron/jobs.js";
import type { DaemonContext } from "./context.js";

/** What scheduled turns need from the turn module. */
export interface CronDeps {
  startSession: (title?: string) => string | null;
  runMessage: (text: string, wanted?: string) => Promise<void>;
}

/** The thirty-second schedule tick. */
export interface CronRunner {
  /** Reads the last-run state, runs due jobs now, then ticks every thirty seconds. */
  startCron: () => Promise<void>;
}

/**
 * Scheduled turns. The schedule file is part of the agent, the "when did it
 * last run" file is not: every device keeps its own, so a job does not fire
 * twice because two machines are awake.
 */
export function createCronRunner(ctx: DaemonContext, deps: CronDeps): CronRunner {
  const cronStatePath = join(ctx.paths.workspace, "cron-state.json");
  const lastRun = new Map<string, number>();
  let cronTimer: NodeJS.Timeout | null = null;
  /** A bad schedule is reported once, not every thirty seconds. */
  const warnedSchedules = new Set<string>();

  const readCronState = async (): Promise<void> => {
    try {
      const raw = await readFileAsync(cronStatePath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, number>;
      for (const [id, value] of Object.entries(parsed)) if (typeof value === "number") lastRun.set(id, value);
    } catch {
      // no runs yet
    }
  };

  const tickCron = async (): Promise<void> => {
    if (ctx.session === null) return;
    const jobs = await loadCron(ctx.paths.home);
    if (jobs.length === 0) return;
    // A `schedule` that does not parse is skipped, never rounded to a
    // near-enough rhythm: one line says which job and why, once.
    for (const job of unparseableSchedule(jobs)) {
      if (warnedSchedules.has(job.id)) continue;
      warnedSchedules.add(job.id);
      ctx.log(`cron: skipping "${job.title}" — cannot parse schedule "${job.schedule ?? ""}"`);
    }
    const due = dueJobs(jobs, lastRun, Date.now());
    for (const job of due) {
      lastRun.set(job.id, Date.now());
      await writeFileAsync(cronStatePath, JSON.stringify(Object.fromEntries(lastRun)), "utf8").catch(() => undefined);
      const existing = readSessions(ctx.session.store.read(ctx.session.identity.chainId, 1, 100_000)).sessions.find(
        (entry) => entry.title === job.title,
      );
      const target = existing?.id ?? deps.startSession(job.title);
      if (target === null || target === undefined) continue;
      ctx.log(`cron: running "${job.title}"`);
      await deps.runMessage(job.prompt, target);
    }
  };

  const startCron = async (): Promise<void> => {
    if (ctx.session === null) return;
    await readCronState();
    await tickCron().catch((error: unknown) => ctx.log("cron: " + String(error)));
    if (cronTimer !== null) return;
    cronTimer = setInterval(() => {
      void tickCron().catch((error: unknown) => ctx.log("cron: " + String(error)));
    }, 30_000);
    cronTimer.unref();
  };

  return { startCron };
}
