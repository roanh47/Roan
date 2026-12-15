/**
 * Which notifications may interrupt, and when none may.
 *
 * The master switch (`notifications` in the settings) stays the one big
 * lever; these preferences refine it per kind — a finished turn, an ended
 * job, a question, an approval — and add a quiet-hours window in which
 * nothing interrupts, approvals included: the owner set the window, and a
 * gate that second-guesses it is not a gate. Like every setting they are
 * synced (rule 9); the window is read against each device's own clock, so
 * 23:00–07:00 means local night wherever the notification would show.
 */

export interface NotificationPrefs {
  readonly turnDone: boolean;
  readonly jobDone: boolean;
  readonly question: boolean;
  readonly approval: boolean;
  /** "HH:MM" local time the quiet window starts, or null for no window. */
  readonly quietStart: string | null;
  /** "HH:MM" local time the quiet window ends (exclusive), or null. */
  readonly quietEnd: string | null;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  turnDone: true,
  jobDone: true,
  question: true,
  approval: true,
  quietStart: null,
  quietEnd: null,
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isQuietTime(value: unknown): value is string {
  return typeof value === "string" && TIME.test(value);
}

/**
 * A hand-edited config may hold anything: only a literal `false` turns a
 * kind off (the master switch's rule), and a malformed quiet time means
 * no window rather than a window nobody can predict.
 */
export function parseNotificationPrefs(raw: unknown): NotificationPrefs {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return DEFAULT_NOTIFICATION_PREFS;
  }
  const entry = raw as Record<string, unknown>;
  const kind = (key: "turnDone" | "jobDone" | "question" | "approval"): boolean =>
    entry[key] !== false;
  const quietStart = isQuietTime(entry["quietStart"]) ? entry["quietStart"] : null;
  const quietEnd = isQuietTime(entry["quietEnd"]) ? entry["quietEnd"] : null;
  return {
    turnDone: kind("turnDone"),
    jobDone: kind("jobDone"),
    question: kind("question"),
    approval: kind("approval"),
    // Half a window is no window.
    quietStart: quietStart !== null && quietEnd !== null ? quietStart : null,
    quietEnd: quietStart !== null && quietEnd !== null ? quietEnd : null,
  };
}

function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

/**
 * Is `at` inside the quiet window? Start inclusive, end exclusive; a
 * window whose start is after its end crosses midnight (23:00–07:00).
 * Equal start and end is no window at all, not a silent day.
 */
export function isQuietAt(prefs: NotificationPrefs, at: Date): boolean {
  if (prefs.quietStart === null || prefs.quietEnd === null) return false;
  const start = minutesOf(prefs.quietStart);
  const end = minutesOf(prefs.quietEnd);
  if (start === end) return false;
  const now = at.getHours() * 60 + at.getMinutes();
  return start < end ? now >= start && now < end : now >= start || now < end;
}
