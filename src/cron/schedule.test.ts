import assert from "node:assert/strict";
import { test } from "node:test";
import { formatOnce, isOneShot, MAX_EVERY_MINUTES, nextRunAt, parseSchedule } from "./schedule.js";
import { createFakeClock } from "../testing/fake-clock.js";

/** Local wall-clock fields, so the assertions do not depend on the test host. */
/** nextRunAt for a repeating schedule, which always has a next firing. */
function mustNext(schedule: Parameters<typeof nextRunAt>[0], now: number): number {
  const next = nextRunAt(schedule, now);
  assert.ok(next !== null, "a repeating schedule always has a next run");
  return next;
}

function localParts(ms: number): { day: number; hour: number; minute: number } {
  const date = new Date(ms);
  return { day: date.getDate(), hour: date.getHours(), minute: date.getMinutes() };
}

test("every Nm and every Nh normalise to minutes", () => {
  assert.deepEqual(parseSchedule("every 30m"), { kind: "every", minutes: 30 });
  assert.deepEqual(parseSchedule("every 2h"), { kind: "every", minutes: 120 });
  assert.deepEqual(parseSchedule("  every   45m  "), { kind: "every", minutes: 45 });
  assert.deepEqual(parseSchedule("EVERY 1H"), { kind: "every", minutes: 60 });
});

test("daily HH:MM normalises to hour and minute", () => {
  assert.deepEqual(parseSchedule("daily 07:30"), { kind: "daily", hour: 7, minute: 30 });
  assert.deepEqual(parseSchedule("Daily 23:05"), { kind: "daily", hour: 23, minute: 5 });
  assert.deepEqual(parseSchedule("daily 0:00"), { kind: "daily", hour: 0, minute: 0 });
});

test("rubbish schedules are null, never a guess", () => {
  for (const spec of [
    "",
    "every",
    "every 30",
    "every 0m",
    "every 0h",
    "every -5m",
    "every m",
    "every 30s",
    "every 2d",
    `every ${String(MAX_EVERY_MINUTES / 60 + 1)}h`,
    "daily",
    "daily 24:00",
    "daily 07:60",
    "daily 7:3",
    "daily 07:30:00",
    "daily 0730",
    "every day at 7 o'clock",
    "*/30 * * * *",
  ]) {
    assert.equal(parseSchedule(spec), null, `${JSON.stringify(spec)} should not parse`);
  }
});

test("every: the next run is one interval after now", () => {
  const schedule = { kind: "every", minutes: 30 } as const;
  const now = 1_700_000_000_000;
  assert.equal(nextRunAt(schedule, now), now + 30 * 60_000);
});

test("daily: still ahead today means today", () => {
  const clock = createFakeClock("2026-03-10T06:00:00");
  const next = mustNext({ kind: "daily", hour: 7, minute: 30 }, clock.now());
  const parts = localParts(next);
  assert.deepEqual(parts, { day: 10, hour: 7, minute: 30 });
  assert.ok(next > clock.now());
});

test("daily: already past means tomorrow, not a late catch-up", () => {
  const clock = createFakeClock("2026-03-10T09:00:00");
  const next = mustNext({ kind: "daily", hour: 7, minute: 30 }, clock.now());
  assert.deepEqual(localParts(next), { day: 11, hour: 7, minute: 30 });
});

test("daily: exactly on the minute waits for tomorrow (no double fire)", () => {
  const clock = createFakeClock("2026-03-10T07:30:00");
  const next = mustNext({ kind: "daily", hour: 7, minute: 30 }, clock.now());
  assert.deepEqual(localParts(next), { day: 11, hour: 7, minute: 30 });
});

test("daily: crosses midnight and month end", () => {
  const clock = createFakeClock("2026-03-31T23:45:00");
  const next = mustNext({ kind: "daily", hour: 7, minute: 30 }, clock.now());
  const date = new Date(next);
  assert.deepEqual(
    { month: date.getMonth(), day: date.getDate(), hour: date.getHours(), minute: date.getMinutes() },
    { month: 3, day: 1, hour: 7, minute: 30 },
  );
});

test("daily: crosses a year boundary", () => {
  const clock = createFakeClock("2026-12-31T22:10:00");
  const next = mustNext({ kind: "daily", hour: 6, minute: 0 }, clock.now());
  const date = new Date(next);
  assert.deepEqual(
    { year: date.getFullYear(), month: date.getMonth(), day: date.getDate(), hour: date.getHours() },
    { year: 2027, month: 0, day: 1, hour: 6 },
  );
});

test("nextRunAt refuses a clock it cannot use", () => {
  assert.throws(() => mustNext({ kind: "every", minutes: 5 }, Number.NaN), /finite epoch/);
  assert.throws(() => mustNext({ kind: "every", minutes: 0 }, 0), /positive integer/);
  assert.throws(() => mustNext({ kind: "daily", hour: 25, minute: 0 }, 0), /24h clock/);
  assert.throws(() => mustNext({ kind: "weekly", day: 7, hour: 7, minute: 0 }, 0), /0-6/);
});

test("weekdays, weekends and weekly parse to their day sets", () => {
  assert.deepEqual(parseSchedule("weekdays 07:30"), { kind: "weekdays", hour: 7, minute: 30 });
  assert.deepEqual(parseSchedule("Weekends 9:05"), { kind: "weekends", hour: 9, minute: 5 });
  assert.deepEqual(parseSchedule("weekly mon 07:30"), { kind: "weekly", day: 1, hour: 7, minute: 30 });
  assert.deepEqual(parseSchedule("weekly Sunday 18:00"), { kind: "weekly", day: 0, hour: 18, minute: 0 });
  assert.deepEqual(parseSchedule("WEEKLY THURS 18:00"), { kind: "weekly", day: 4, hour: 18, minute: 0 });
});

test("once and in parse; one-shots know what they are", () => {
  const at = new Date(2026, 11, 20, 7, 30, 0, 0).getTime();
  assert.deepEqual(parseSchedule("once 2026-12-20 07:30"), { kind: "once", at });
  assert.deepEqual(parseSchedule("in 30m"), { kind: "in", minutes: 30 });
  assert.deepEqual(parseSchedule("in 2h"), { kind: "in", minutes: 120 });
  assert.deepEqual(parseSchedule("in 3d"), { kind: "in", minutes: 3 * 24 * 60 });
  assert.equal(isOneShot({ kind: "once", at }), true);
  assert.equal(isOneShot({ kind: "in", minutes: 5 }), true);
  assert.equal(isOneShot({ kind: "daily", hour: 7, minute: 30 }), false);
  assert.equal(formatOnce(at), "once 2026-12-20 07:30");
});

test("the new forms reject rubbish the same way", () => {
  for (const spec of [
    "weekdays",
    "weekdays 24:00",
    "weekday 07:30",
    "weekly 07:30",
    "weekly funday 07:30",
    "weekly mon 25:00",
    "weekly mon",
    "once 2026-12-20",
    "once 20-12-2026 07:30",
    "once 2026-02-30 07:30",
    "once 2026-13-01 07:30",
    "once 2026-12-20 24:00",
    "in",
    "in 0m",
    "in -5m",
    "in 30s",
    "in 400d",
    "in 2",
  ]) {
    assert.equal(parseSchedule(spec), null, `${JSON.stringify(spec)} should not parse`);
  }
});

/** 2026-03-13 is a Friday; the weekend and Monday follow. */
test("weekdays skips the weekend, weekends skips the week", () => {
  const fridayEvening = new Date(2026, 2, 13, 20, 0, 0, 0).getTime();
  assert.equal(new Date(fridayEvening).getDay(), 5);
  const weekdays = nextRunAt({ kind: "weekdays", hour: 7, minute: 30 }, fridayEvening);
  assert.ok(weekdays !== null);
  assert.deepEqual(
    { day: new Date(weekdays).getDate(), dow: new Date(weekdays).getDay() },
    { day: 16, dow: 1 },
    "Friday evening waits for Monday",
  );
  const weekends = nextRunAt({ kind: "weekends", hour: 7, minute: 30 }, fridayEvening);
  assert.ok(weekends !== null);
  assert.deepEqual(
    { day: new Date(weekends).getDate(), dow: new Date(weekends).getDay() },
    { day: 14, dow: 6 },
    "Friday evening waits for Saturday",
  );
  // Still ahead on a matching day means today; exactly on the minute does not.
  const fridayMorning = new Date(2026, 2, 13, 6, 0, 0, 0).getTime();
  assert.equal(new Date(nextRunAt({ kind: "weekdays", hour: 7, minute: 30 }, fridayMorning) ?? 0).getDate(), 13);
  const fridayOnTheMinute = new Date(2026, 2, 13, 7, 30, 0, 0).getTime();
  assert.equal(new Date(nextRunAt({ kind: "weekdays", hour: 7, minute: 30 }, fridayOnTheMinute) ?? 0).getDate(), 16);
});

test("weekly lands on its day, a week out when it just passed", () => {
  const wednesday = new Date(2026, 2, 11, 20, 0, 0, 0).getTime();
  assert.equal(new Date(wednesday).getDay(), 3);
  const monday = nextRunAt({ kind: "weekly", day: 1, hour: 7, minute: 30 }, wednesday);
  assert.ok(monday !== null);
  assert.deepEqual(
    { day: new Date(monday).getDate(), dow: new Date(monday).getDay() },
    { day: 16, dow: 1 },
  );
  const mondayOnTheMinute = new Date(2026, 2, 16, 7, 30, 0, 0).getTime();
  const nextWeek = nextRunAt({ kind: "weekly", day: 1, hour: 7, minute: 30 }, mondayOnTheMinute);
  assert.ok(nextWeek !== null);
  assert.equal(new Date(nextWeek).getDate(), 23);
});

test("once is its moment, then nothing; in counts from now", () => {
  const at = new Date(2026, 11, 20, 7, 30, 0, 0).getTime();
  assert.equal(nextRunAt({ kind: "once", at }, at - 60_000), at);
  assert.equal(nextRunAt({ kind: "once", at }, at), null, "strictly after: the moment itself is spent");
  assert.equal(nextRunAt({ kind: "once", at }, at + 60_000), null);
  assert.equal(nextRunAt({ kind: "in", minutes: 90 }, at), at + 90 * 60_000);
});

test("DST: wall-clock forms keep the wall clock across the spring gap and autumn overlap", () => {
  const previous = process.env["TZ"];
  process.env["TZ"] = "Europe/Amsterdam";
  try {
    // 2026-03-29 springs forward 02:00 -> 03:00; 2026-10-25 falls back.
    const saturdayBeforeGap = new Date(2026, 2, 28, 20, 0, 0, 0).getTime();
    const gapDay = nextRunAt({ kind: "daily", hour: 7, minute: 30 }, saturdayBeforeGap);
    assert.ok(gapDay !== null);
    assert.deepEqual(localParts(gapDay), { day: 29, hour: 7, minute: 30 });
    assert.equal(gapDay - saturdayBeforeGap, 10.5 * 3_600_000, "the 23-hour day is an hour shorter");
    // A time inside the gap shifts forward past it, as documented.
    const inGap = nextRunAt({ kind: "daily", hour: 2, minute: 30 }, saturdayBeforeGap);
    assert.ok(inGap !== null);
    assert.deepEqual(localParts(inGap), { day: 29, hour: 3, minute: 30 });
    const saturdayBeforeOverlap = new Date(2026, 9, 24, 20, 0, 0, 0).getTime();
    const overlapDay = nextRunAt({ kind: "daily", hour: 7, minute: 30 }, saturdayBeforeOverlap);
    assert.ok(overlapDay !== null);
    assert.deepEqual(localParts(overlapDay), { day: 25, hour: 7, minute: 30 });
    assert.equal(overlapDay - saturdayBeforeOverlap, 12.5 * 3_600_000, "the 25-hour day is an hour longer");
    // The repeated hour fires at its first occurrence only: after it, the
    // next run is tomorrow, not the second 02:30.
    const firstRepeat = new Date(2026, 9, 25, 2, 30, 0, 0).getTime();
    const afterRepeat = nextRunAt({ kind: "daily", hour: 2, minute: 30 }, firstRepeat);
    assert.ok(afterRepeat !== null);
    assert.deepEqual(localParts(afterRepeat), { day: 26, hour: 2, minute: 30 });
  } finally {
    if (previous === undefined) delete process.env["TZ"];
    else process.env["TZ"] = previous;
  }
});
