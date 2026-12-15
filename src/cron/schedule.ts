/**
 * When a background task runs, as data.
 *
 * A spec is the short form a person types — `every 30m`, `daily 07:30`,
 * `weekdays 07:30`, `weekly mon 07:30`, `once 2026-12-20 07:30`, `in 2h` —
 * not a cron expression. `parseSchedule` turns it into a normalised object
 * or null, and `nextRunAt` answers the only question the scheduler asks:
 * given a clock reading, when is this due next?
 *
 * Clock semantics: every wall-clock form (`daily`, `weekdays`, `weekends`,
 * `weekly`, `once`) is in the local time of the device that fires it. The
 * chain carries the spec, not a timezone, so "07:30" means 07:30 wherever
 * the awake device sits; two devices in different zones fold the same claim
 * events, so the job still fires once, at the first device's 07:30. Dates
 * are built from local calendar fields rather than by adding 24 hours, so a
 * day that is 23 or 25 hours long (daylight saving) still fires at the
 * wall-clock time the person asked for. A wall-clock time that does not
 * exist on a spring-forward day (02:30 when the clock jumps 02:00 → 03:00)
 * is read the way `Date` reads it: shifted forward past the gap. A time
 * that occurs twice on a fall-back day fires at its first occurrence, and
 * the strictly-after rule in `nextRunAt` keeps the second one from firing
 * again.
 *
 * `in <n>m|h|d` is relative, so it has no meaning until it is anchored.
 * The daemon anchors it the moment it first sees the job — at save time in
 * the app, or on the first scheduler tick for a hand-edited file — by
 * rewriting it to the equivalent `once …` spec (see `anchorRelative` in
 * jobs.ts). The stored spec is therefore always absolute, and a restart or
 * a second device can never re-anchor it to a later moment.
 *
 * Nothing here reads the clock itself: `now` is always an argument, so the
 * whole module is pure and a test can aim it at any minute of any day.
 */

/** Repeat every `minutes` minutes, measured from the previous firing. */
export interface EverySchedule {
  readonly kind: "every";
  readonly minutes: number;
}

/** A wall-clock moment, once a day, in the machine's local time. */
export interface DailySchedule {
  readonly kind: "daily";
  readonly hour: number;
  readonly minute: number;
}

/** A wall-clock moment on Monday–Friday, local time. */
export interface WeekdaysSchedule {
  readonly kind: "weekdays";
  readonly hour: number;
  readonly minute: number;
}

/** A wall-clock moment on Saturday–Sunday, local time. */
export interface WeekendsSchedule {
  readonly kind: "weekends";
  readonly hour: number;
  readonly minute: number;
}

/** A wall-clock moment once a week. `day` is `Date.getDay()`: 0 = Sunday. */
export interface WeeklySchedule {
  readonly kind: "weekly";
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

/**
 * One absolute moment, local time, as epoch milliseconds. Fires once; the
 * scheduler disables the job after firing it.
 */
export interface OnceSchedule {
  readonly kind: "once";
  readonly at: number;
}

/**
 * A relative one-shot: `in 30m`. Parsed, but never stored — the daemon
 * anchors it to a `once` spec when it first sees the job.
 */
export interface InSchedule {
  readonly kind: "in";
  readonly minutes: number;
}

export type Schedule =
  | EverySchedule
  | DailySchedule
  | WeekdaysSchedule
  | WeekendsSchedule
  | WeeklySchedule
  | OnceSchedule
  | InSchedule;

/** Longest accepted repeat: a day. Anything longer belongs in `daily`. */
export const MAX_EVERY_MINUTES = 24 * 60;

/** Longest accepted `in` delay: a year. Further out belongs in `once`. */
export const MAX_IN_MINUTES = 365 * 24 * 60;

/** `every <n>m` / `every <n>h`, case-insensitive, one space or more. */
const EVERY = /^every\s+(\d+)\s*(m|h)$/i;
/** `daily HH:MM`, one or two hour digits, exactly two minute digits. */
const DAILY = /^daily\s+(\d{1,2}):(\d{2})$/i;
const WEEKDAYS = /^weekdays\s+(\d{1,2}):(\d{2})$/i;
const WEEKENDS = /^weekends\s+(\d{1,2}):(\d{2})$/i;
const WEEKLY = /^weekly\s+([a-z]+)\s+(\d{1,2}):(\d{2})$/i;
const ONCE = /^once\s+(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})$/i;
const IN = /^in\s+(\d+)\s*(m|h|d)$/i;

/** Day names as people type them; the value is `Date.getDay()`. */
const DAY_NAMES: Readonly<Record<string, number>> = Object.freeze({
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
});

/** A valid 24h clock time, or null. */
function clockTime(hourText: string, minuteText: string): { hour: number; minute: number } | null {
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/**
 * Reads a schedule spec.
 *
 * Returns null for anything it does not understand rather than guessing: a
 * job with a spec nobody can parse must not be silently rescheduled to some
 * near-enough rhythm. Ranges are checked, so `every 0m`, `daily 24:00`,
 * `weekly funday 07:30` and `once 2026-02-30 07:30` are all rejected.
 */
export function parseSchedule(spec: string): Schedule | null {
  if (typeof spec !== "string") return null;
  const text = spec.trim();

  const every = EVERY.exec(text);
  if (every !== null) {
    const amount = Number(every[1]);
    const unit = every[2]?.toLowerCase();
    const minutes = unit === "h" ? amount * 60 : amount;
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_EVERY_MINUTES) return null;
    return { kind: "every", minutes };
  }

  const daily = DAILY.exec(text);
  if (daily !== null) {
    const time = clockTime(daily[1] ?? "", daily[2] ?? "");
    return time === null ? null : { kind: "daily", ...time };
  }

  const weekdays = WEEKDAYS.exec(text);
  if (weekdays !== null) {
    const time = clockTime(weekdays[1] ?? "", weekdays[2] ?? "");
    return time === null ? null : { kind: "weekdays", ...time };
  }

  const weekends = WEEKENDS.exec(text);
  if (weekends !== null) {
    const time = clockTime(weekends[1] ?? "", weekends[2] ?? "");
    return time === null ? null : { kind: "weekends", ...time };
  }

  const weekly = WEEKLY.exec(text);
  if (weekly !== null) {
    const day = DAY_NAMES[(weekly[1] ?? "").toLowerCase()];
    const time = clockTime(weekly[2] ?? "", weekly[3] ?? "");
    if (day === undefined || time === null) return null;
    return { kind: "weekly", day, ...time };
  }

  const once = ONCE.exec(text);
  if (once !== null) {
    const year = Number(once[1]);
    const month = Number(once[2]);
    const dayOfMonth = Number(once[3]);
    const time = clockTime(once[4] ?? "", once[5] ?? "");
    if (time === null || month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31) return null;
    const at = new Date(year, month - 1, dayOfMonth, time.hour, time.minute, 0, 0);
    // `Date` normalises 30 February into March; a date that does not exist
    // is a typo, not a request for the next real day. The hour is not
    // compared: a nonexistent wall-clock hour on a DST gap day is shifted
    // forward by design (see the module note), the date is not.
    if (at.getFullYear() !== year || at.getMonth() !== month - 1 || at.getDate() !== dayOfMonth) {
      return null;
    }
    return { kind: "once", at: at.getTime() };
  }

  const relative = IN.exec(text);
  if (relative !== null) {
    const amount = Number(relative[1]);
    const unit = relative[2]?.toLowerCase();
    const minutes = unit === "d" ? amount * 24 * 60 : unit === "h" ? amount * 60 : amount;
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_IN_MINUTES) return null;
    return { kind: "in", minutes };
  }

  return null;
}

/** True for the one-shot forms: they fire once and then disable. */
export function isOneShot(schedule: Schedule): boolean {
  return schedule.kind === "once" || schedule.kind === "in";
}

/** `once YYYY-MM-DD HH:MM` in local time — the stored form of a one-shot. */
export function formatOnce(at: number): string {
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return (
    `once ${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/** Local wall-clock moment `offsetDays` after the day `from` falls on. */
function localAt(from: Date, offsetDays: number, hour: number, minute: number): number {
  // `Date` normalises day 32 and month overflow, and keeps the wall-clock
  // fields across a DST shift.
  return new Date(
    from.getFullYear(),
    from.getMonth(),
    from.getDate() + offsetDays,
    hour,
    minute,
    0,
    0,
  ).getTime();
}

/**
 * The first firing strictly after `now`, or `null` when there is none: a
 * `once` moment that has passed never fires again from here (a job that
 * never ran and is already past its moment is due immediately — that is
 * `dueJobs`' catch-up rule, not a next run).
 *
 * `every` counts from `now`, so a job first seen at boot waits one full
 * interval instead of firing the moment the app opens. The wall-clock
 * forms are the next time the local clock reads `hour:minute` on a matching
 * day; when the clock is already at that minute the answer is the next
 * matching day, which is what keeps a minute of polling from turning into
 * two runs. `in` counts from `now` — in practice the daemon anchors it to
 * a `once` before it can be scheduled, so this is the anchor arithmetic.
 */
export function nextRunAt(schedule: Schedule, now: number): number | null {
  if (!Number.isFinite(now)) {
    throw new Error(`nextRunAt: now must be a finite epoch in ms, got ${String(now)}`);
  }

  if (schedule.kind === "every" || schedule.kind === "in") {
    if (!Number.isInteger(schedule.minutes) || schedule.minutes < 1) {
      throw new Error(
        `nextRunAt: ${schedule.kind}-minutes must be a positive integer, got ${String(schedule.minutes)}`,
      );
    }
    return now + schedule.minutes * 60_000;
  }

  if (schedule.kind === "once") {
    if (!Number.isFinite(schedule.at)) {
      throw new Error(`nextRunAt: once moment must be a finite epoch in ms, got ${String(schedule.at)}`);
    }
    return schedule.at > now ? schedule.at : null;
  }

  const { hour, minute } = schedule;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error(`nextRunAt: time must be a valid 24h clock time, got ${String(hour)}:${String(minute)}`);
  }
  if (schedule.kind === "weekly" && (!Number.isInteger(schedule.day) || schedule.day < 0 || schedule.day > 6)) {
    throw new Error(`nextRunAt: weekly day must be 0-6, got ${String(schedule.day)}`);
  }

  const matches = (dayOfWeek: number): boolean => {
    switch (schedule.kind) {
      case "daily":
        return true;
      case "weekdays":
        return dayOfWeek >= 1 && dayOfWeek <= 5;
      case "weekends":
        return dayOfWeek === 0 || dayOfWeek === 6;
      case "weekly":
        return dayOfWeek === schedule.day;
    }
  };

  const current = new Date(now);
  // Eight days always contains a matching day strictly after `now`: the
  // worst case is a weekly slot that just passed, due again in seven.
  for (let offset = 0; offset <= 7; offset++) {
    const candidate = localAt(current, offset, hour, minute);
    if (candidate <= now) continue;
    if (matches(new Date(candidate).getDay())) return candidate;
  }
  // Unreachable for a valid schedule; a throw beats a silent wrong rhythm.
  throw new Error(`nextRunAt: no firing found for ${schedule.kind} schedule`);
}
