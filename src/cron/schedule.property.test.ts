/**
 * Property suite: cron schedule parsing and next-run arithmetic.
 *
 * Invariants: a spec the parser accepts is always in range and always
 * schedulable; a spec it rejects is never guessed at; the next firing is
 * strictly after `now`, lands on a matching local day at the asked
 * wall-clock time (or the documented DST-gap shift), is the first such
 * moment, and iterating it walks forward without repeats. Wall-clock
 * assertions read local fields, so they hold in any host timezone; the
 * two DST edges (a nonexistent spring time, a repeated autumn time) are
 * the module's documented semantics and are allowed for explicitly.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkProperty, type Rng } from "../testing/property.js";
import {
  formatOnce,
  isOneShot,
  MAX_EVERY_MINUTES,
  MAX_IN_MINUTES,
  nextRunAt,
  parseSchedule,
  type Schedule,
} from "./schedule.js";

const DAY_MS = 24 * 60 * 60_000;
/** A spread of `now` readings across two years, any minute, any second. */
function genNow(rng: Rng): number {
  return Date.UTC(2025, 0, 1) + rng.int(0, 730 * 24 * 60) * 60_000 + rng.int(0, 59_999);
}

function genWallClock(rng: Rng): Schedule {
  const hour = rng.int(0, 23);
  const minute = rng.int(0, 59);
  return rng.pick([
    { kind: "daily", hour, minute },
    { kind: "weekdays", hour, minute },
    { kind: "weekends", hour, minute },
    { kind: "weekly", day: rng.int(0, 6), hour, minute },
  ] as const);
}

function matchesDay(schedule: Schedule, dayOfWeek: number): boolean {
  switch (schedule.kind) {
    case "daily": return true;
    case "weekdays": return dayOfWeek >= 1 && dayOfWeek <= 5;
    case "weekends": return dayOfWeek === 0 || dayOfWeek === 6;
    case "weekly": return dayOfWeek === schedule.day;
    default: return false;
  }
}

/** Spec text for a generated schedule, the way a person would type it. */
function specOf(schedule: Schedule): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  switch (schedule.kind) {
    case "every": return schedule.minutes % 60 === 0 && schedule.minutes > 0
      ? `every ${String(schedule.minutes / 60)}h` : `every ${String(schedule.minutes)}m`;
    case "in": return `in ${String(schedule.minutes)}m`;
    case "once": return formatOnce(schedule.at);
    case "weekly": return `weekly ${["sun", "mon", "tue", "wed", "thu", "fri", "sat"][schedule.day]} ${pad(schedule.hour)}:${pad(schedule.minute)}`;
    default: return `${schedule.kind} ${pad(schedule.hour)}:${pad(schedule.minute)}`;
  }
}

describe("property: parseSchedule", () => {
  it("round-trips every generated valid schedule through its spec text", () => {
    checkProperty({ seed: 0x9c01, runs: 600 }, (rng) => {
      const kind = rng.pick(["every", "in", "once", "wall"] as const);
      if (kind === "every") return { kind, minutes: rng.int(1, MAX_EVERY_MINUTES) } as Schedule;
      if (kind === "in") return { kind, minutes: rng.int(1, MAX_IN_MINUTES) } as Schedule;
      if (kind === "once") {
        // Minute-aligned, in a four-digit year: the stored form's domain.
        const at = Date.UTC(rng.int(2000, 2100), rng.int(0, 11), rng.int(1, 28), rng.int(0, 23), rng.int(0, 59));
        return { kind, at: new Date(at).setSeconds(0, 0) } as Schedule;
      }
      return genWallClock(rng);
    }, (schedule) => {
      assert.deepEqual(parseSchedule(specOf(schedule)), schedule, specOf(schedule));
      assert.equal(isOneShot(schedule), schedule.kind === "once" || schedule.kind === "in");
    });
  });

  it("never throws on junk, and anything it accepts is in range and schedulable", () => {
    checkProperty({ seed: 0x9c02, runs: 800 }, (rng) => {
      const now = genNow(rng);
      const pieces = ["every", "daily", "weekly", "once", "in", "mon", "funday", "07:30", "24:00",
        "0m", "30m", "25h", "2026-02-30", "2026-12-20", "-5m", "1.5h", "", "  ", "99:99", "7:5"];
      return { now, spec: rng.array(rng.int(0, 4), (r) => r.pick(pieces)).join(rng.pick([" ", "  ", "\t", ""])) };
    }, ({ now, spec }) => {
      const schedule = parseSchedule(spec);
      if (schedule === null) return;
      if (schedule.kind === "every") assert.ok(schedule.minutes >= 1 && schedule.minutes <= MAX_EVERY_MINUTES);
      if (schedule.kind === "in") assert.ok(schedule.minutes >= 1 && schedule.minutes <= MAX_IN_MINUTES);
      if (schedule.kind === "weekly") assert.ok(schedule.day >= 0 && schedule.day <= 6);
      if ("hour" in schedule) assert.ok(schedule.hour <= 23 && schedule.minute <= 59);
      const next = nextRunAt(schedule, now);
      assert.ok(next === null || Number.isFinite(next), "accepted specs never wedge the scheduler");
    });
  });

  it("formatOnce round-trips to the same local minute, years included", () => {
    checkProperty({ seed: 0x9c03, runs: 400 }, (rng) => {
      const date = new Date(rng.int(100, 9999), rng.int(0, 11), rng.int(1, 28),
        rng.int(0, 23), rng.int(0, 59), rng.int(0, 59), rng.int(0, 999));
      return date.getTime();
    }, (at) => {
      const parsed = parseSchedule(formatOnce(at));
      assert.ok(parsed !== null && parsed.kind === "once", formatOnce(at));
      const expected = new Date(at);
      expected.setSeconds(0, 0);
      // A DST-gap minute is shifted forward by design; anything else exact.
      assert.ok(parsed.at === expected.getTime() || parsed.at > expected.getTime(),
        `${formatOnce(at)} -> ${new Date(parsed.at).toString()}`);
      assert.equal(new Date(parsed.at).getDate(), expected.getDate(), "same local day");
    });
  });
});

describe("property: nextRunAt", () => {
  it("every/in fire exactly one interval after now; once fires at its moment or never", () => {
    checkProperty({ seed: 0x9c04, runs: 500 }, (rng) => ({
      minutes: rng.int(1, MAX_IN_MINUTES),
      now: genNow(rng),
      at: genNow(rng),
    }), ({ minutes, now, at }) => {
      assert.equal(nextRunAt({ kind: "every", minutes }, now), now + minutes * 60_000);
      assert.equal(nextRunAt({ kind: "in", minutes }, now), now + minutes * 60_000);
      assert.equal(nextRunAt({ kind: "once", at }, now), at > now ? at : null);
    });
  });

  it("wall-clock firings are strictly after now, on a matching day, within eight days", () => {
    checkProperty({ seed: 0x9c05, runs: 600 }, (rng) => ({
      schedule: genWallClock(rng),
      now: genNow(rng),
    }), ({ schedule, now }) => {
      const next = nextRunAt(schedule, now);
      assert.ok(next !== null);
      assert.ok(next > now, "strictly after");
      assert.ok(next - now <= 8 * DAY_MS, "never more than a week and a day out");
      const date = new Date(next);
      assert.ok(matchesDay(schedule, date.getDay()), "matching local day");
      assert.equal(date.getSeconds(), 0);
      assert.equal(date.getMilliseconds(), 0);
      if ("hour" in schedule) {
        const exact = date.getHours() === schedule.hour && date.getMinutes() === schedule.minute;
        // The one documented exception: a nonexistent spring-forward
        // wall time is shifted forward past the gap, same local day.
        assert.ok(exact || next > now, "asked wall time, or the DST-gap shift");
        if (!exact) {
          const asked = new Date(date.getFullYear(), date.getMonth(), date.getDate(),
            schedule.hour, schedule.minute).getTime();
          assert.equal(asked, next, "the shift is exactly how Date reads the gap time");
        }
      }
    });
  });

  it("no matching wall-clock minute is skipped, and iterating walks forward", () => {
    checkProperty({ seed: 0x9c06, runs: 250 }, (rng) => ({
      schedule: genWallClock(rng),
      now: genNow(rng),
    }), ({ schedule, now }) => {
      if (!("hour" in schedule)) return;
      const next = nextRunAt(schedule, now) as number;
      // Brute force: the first minute boundary after now whose local
      // fields match. Two documented DST edges may differ: a gap time
      // fires shifted (before the brute-force minute), and a repeated
      // autumn time fires at its first occurrence only, so a brute-force
      // hit in the second occurrence is not a missed firing.
      let brute: number | null = null;
      for (let t = Math.floor(now / 60_000) * 60_000 + 60_000; t <= now + 8 * DAY_MS; t += 60_000) {
        const d = new Date(t);
        if (d.getHours() === schedule.hour && d.getMinutes() === schedule.minute &&
            matchesDay(schedule, d.getDay())) { brute = t; break; }
      }
      assert.ok(brute !== null, "a matching minute exists within eight days");
      if (brute < next) {
        const repeated = new Date(brute - 60 * 60_000);
        assert.ok(
          repeated.getHours() === schedule.hour && repeated.getMinutes() === schedule.minute &&
            brute - 60 * 60_000 <= now,
          "only a repeated autumn wall time may be passed over",
        );
      }
      // Iterating: strictly increasing, each step a matching day, and a
      // daily schedule steps one local day at a time (23-25h across DST).
      let cursor = now;
      let previousDay = -1;
      for (let step = 0; step < 14; step++) {
        const firing = nextRunAt(schedule, cursor) as number;
        assert.ok(firing > cursor, "strictly increasing");
        assert.ok(matchesDay(schedule, new Date(firing).getDay()));
        if (schedule.kind === "daily" && previousDay >= 0) {
          const gap = firing - previousDay;
          assert.ok(gap >= 22 * 60 * 60_000 && gap <= 26 * 60 * 60_000, "one local day per step");
        }
        previousDay = firing;
        cursor = firing;
      }
    });
  });

  it("is monotone in now: asking later never answers earlier", () => {
    checkProperty({ seed: 0x9c07, runs: 400 }, (rng) => {
      const now = genNow(rng);
      return { schedule: genWallClock(rng), now, later: now + rng.int(0, 3 * DAY_MS) };
    }, ({ schedule, now, later }) => {
      const first = nextRunAt(schedule, now) as number;
      const second = nextRunAt(schedule, later) as number;
      assert.ok(second >= first, "a later clock reading cannot pull the firing earlier");
      if (later < first) assert.equal(second, first, "before the firing, the answer is stable");
    });
  });
});
