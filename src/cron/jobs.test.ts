import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anchorRelative,
  cronJobsProblem,
  disableJob,
  dueJobs,
  jobSchedule,
  parseInterval,
  unparseableSchedule,
  type CronJob,
} from "./jobs.js";

test("intervals are read, rubbish is not", () => {
  assert.equal(parseInterval("30m"), 1_800_000);
  assert.equal(parseInterval("2h"), 7_200_000);
  assert.equal(parseInterval("1d"), 86_400_000);
  assert.equal(parseInterval("90s"), 90_000);
  assert.equal(parseInterval("every day"), null);
});

test("a job that never ran is due, then waits its interval", () => {
  const job: CronJob = { id: "a", title: "Morning", prompt: "good morning", every: "30m" };
  assert.equal(dueJobs([job], new Map(), 0).length, 1);
  assert.equal(dueJobs([job], new Map([["a", 0]]), 1_000).length, 0);
  assert.equal(dueJobs([job], new Map([["a", 0]]), 1_800_001).length, 1);
});

test("a disabled job never fires", () => {
  const job: CronJob = { id: "b", title: "Off", prompt: "no", every: "1m", enabled: false };
  assert.deepEqual(dueJobs([job], new Map(), Date.now()), []);
});

test("a legacy every-only job keeps firing without a schedule", () => {
  // A file written before `schedule` existed must not go quiet on upgrade.
  const job: CronJob = { id: "legacy", title: "Old", prompt: "hi", every: "90s" };
  assert.equal(dueJobs([job], new Map([["legacy", 0]]), 89_999).length, 0);
  assert.equal(dueJobs([job], new Map([["legacy", 0]]), 90_000).length, 1);
});

test("a schedule job follows its parsed rhythm", () => {
  const job: CronJob = { id: "s", title: "Alarm", prompt: "good morning", schedule: "daily 07:30" };
  const day = (hour: number, minute: number): number =>
    new Date(2026, 0, 10, hour, minute, 0, 0).getTime();
  const yesterdayEvening = new Date(2026, 0, 9, 20, 0, 0, 0).getTime();

  // Last ran yesterday evening: today's 07:30 slot is the next one.
  assert.equal(dueJobs([job], new Map([["s", yesterdayEvening]]), day(7, 0)).length, 0);
  assert.equal(dueJobs([job], new Map([["s", yesterdayEvening]]), day(7, 31)).length, 1);
  // And once run, it waits for tomorrow.
  assert.equal(dueJobs([job], new Map([["s", day(7, 31)]]), day(20, 0)).length, 0);
});

test("every-style schedules are read by the same path", () => {
  const job: CronJob = { id: "e", title: "Every half hour", prompt: "status", schedule: "every 30m" };
  const start = 1_000_000;
  assert.equal(dueJobs([job], new Map([["e", start]]), start + 1_799_999).length, 0);
  assert.equal(dueJobs([job], new Map([["e", start]]), start + 1_800_000).length, 1);
});

test("a schedule names one rhythm, even when every is also present", () => {
  const job: CronJob = {
    id: "both",
    title: "Both",
    prompt: "cheese",
    every: "1m",
    schedule: "daily 07:30",
  };
  const startedAt = new Date(2026, 0, 10, 7, 31, 0, 0).getTime();
  assert.equal(jobSchedule(job)?.kind, "daily");
  // A minute later the legacy interval would fire; the schedule must win.
  assert.equal(dueJobs([job], new Map([["both", startedAt]]), startedAt + 61_000).length, 0);
});

test("an unparseable schedule is skipped and reported, never guessed", () => {
  const broken: CronJob = { id: "x", title: "Broken", prompt: "oops", schedule: "daily 25:00" };
  const alsoBroken: CronJob = { id: "y", title: "Also", prompt: "oops", schedule: "every day" };
  assert.deepEqual(dueJobs([broken, alsoBroken], new Map(), Date.now()), []);
  assert.deepEqual(
    unparseableSchedule([broken, alsoBroken]).map((job) => job.id),
    ["x", "y"],
  );
  assert.deepEqual(unparseableSchedule([]), []);
});

test("a job without any rhythm is not due and not reported as a bad schedule", () => {
  const job = { id: "n", title: "Empty", prompt: "nothing" } as CronJob;
  assert.deepEqual(dueJobs([job], new Map(), Date.now()), []);
  assert.deepEqual(unparseableSchedule([job]), []);
});

test("weekdays and weekly jobs follow their day set", () => {
  const job: CronJob = { id: "w", title: "Work", prompt: "standup", schedule: "weekdays 07:30" };
  const fridayRun = new Date(2026, 2, 13, 7, 31, 0, 0).getTime();
  const saturday = new Date(2026, 2, 14, 8, 0, 0, 0).getTime();
  const monday = new Date(2026, 2, 16, 7, 31, 0, 0).getTime();
  assert.equal(dueJobs([job], new Map([["w", fridayRun]]), saturday).length, 0);
  assert.equal(dueJobs([job], new Map([["w", fridayRun]]), monday).length, 1);
});

test("a one-shot waits for its moment, catches up once, then never refires", () => {
  const at = new Date(2026, 11, 20, 7, 30, 0, 0).getTime();
  const job: CronJob = { id: "once", title: "Flight", prompt: "check in", schedule: "once 2026-12-20 07:30" };
  assert.equal(dueJobs([job], new Map(), at - 60_000).length, 0, "not before its moment, even never-ran");
  assert.equal(dueJobs([job], new Map(), at).length, 1, "due at its moment");
  assert.equal(dueJobs([job], new Map(), at + 3_600_000).length, 1, "catch-up when every device was off");
  assert.equal(
    dueJobs([job], new Map([["once", at + 1_000]]), at + 86_400_000).length,
    0,
    "a claim at or after the moment spends it, whatever enabled says",
  );
  assert.equal(
    dueJobs([job], new Map([["once", at - 86_400_000]]), at).length,
    1,
    "a claim from before the moment (a reused id) does not spend it",
  );
});

test("an unanchored in job is not due; anchoring makes it a once", () => {
  const job: CronJob = { id: "rel", title: "Tea", prompt: "tea is ready", schedule: "in 30m" };
  const now = new Date(2026, 11, 20, 7, 0, 45, 0).getTime();
  assert.equal(dueJobs([job], new Map(), now + 3_600_000).length, 0);
  const { jobs, changed } = anchorRelative([job], now);
  assert.equal(changed, true);
  // Rounded up to the whole minute: never early.
  assert.equal(jobs[0]?.schedule, "once 2026-12-20 07:31");
  const again = anchorRelative(jobs, now + 3_600_000);
  assert.equal(again.changed, false, "an anchored job is never re-anchored");
  assert.equal(again.jobs[0]?.schedule, "once 2026-12-20 07:31");
  const at = new Date(2026, 11, 20, 7, 31, 0, 0).getTime();
  assert.equal(dueJobs(jobs, new Map(), at - 1).length, 0);
  assert.equal(dueJobs(jobs, new Map(), at).length, 1);
});

test("disableJob switches one job off and leaves the rest", () => {
  const jobs: CronJob[] = [
    { id: "a", title: "A", prompt: "a", schedule: "once 2026-12-20 07:30", enabled: true },
    { id: "b", title: "B", prompt: "b", schedule: "daily 07:30" },
  ];
  const off = disableJob(jobs, "a");
  assert.equal(off[0]?.enabled, false);
  assert.equal(off[1]?.enabled, undefined);
  assert.equal(jobs[0]?.enabled, true, "the input list is not mutated");
});

test("the save gate accepts the new forms and still refuses rubbish", () => {
  for (const schedule of ["weekdays 07:30", "weekends 09:00", "weekly mon 07:30", "once 2026-12-20 07:30", "in 2h"]) {
    assert.equal(
      cronJobsProblem([{ id: "x", title: "X", prompt: "do it", schedule }]),
      null,
      schedule,
    );
  }
  assert.match(
    cronJobsProblem([{ id: "x", title: "X", prompt: "do it", schedule: "weekly funday 07:30" }]) ?? "",
    /nobody can read/,
  );
});
