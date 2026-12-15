/**
 * Desktop notifications, daemon side.
 *
 * The daemon knows when a turn finishes, a background job ends, or the owner
 * is being waited on; the screen may not be looking. So those moments become
 * a local `notify` frame on the control socket — never a chain event: a
 * notification is about this device, right now, and replaying it on another
 * device next week would be noise. The app turns the frame into an OS
 * notification (Notification API in a browser, the shell's own command in
 * the desktop app); whether it shows while the window is focused is the
 * app's call, because only the app knows.
 *
 * The switch is a synced setting like every other (rule 9): turning
 * notifications off on the phone turns them off on the PC. The gate lives
 * here, at the sender, so a frame that exists is a frame that may show.
 */

import {
  isQuietAt,
  type NotificationPrefs,
} from "./notification-prefs.js";

export type { NotificationPrefs };

export type NotifyKind = "turn_done" | "job_done" | "approval" | "question";

export interface NotifyFrame {
  readonly t: "notify";
  readonly kind: NotifyKind;
  readonly title: string;
  readonly body: string;
  /** The conversation to open when the notification is clicked, if any. */
  readonly session?: string;
}

/** The slice of settings the gate reads. */
export interface NotifySettings {
  readonly notifications: boolean;
  /**
   * Per-kind switches and quiet hours. Absent reads as all kinds on, no
   * quiet window — the daemon's settings always carry it; the optionality
   * keeps older callers and tests honest instead of forcing a literal.
   */
  readonly notificationPrefs?: NotificationPrefs;
}

const KIND_SWITCH: Record<NotifyKind, keyof NotificationPrefs> = {
  turn_done: "turnDone",
  job_done: "jobDone",
  approval: "approval",
  question: "question",
};

/** Bodies land on lock screens: keep them short and free of transcript text. */
const MAX_BODY = 140;

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= MAX_BODY ? flat : `${flat.slice(0, MAX_BODY - 1)}…`;
}

/**
 * The frame for one moment, or null when the gate says no: the master
 * switch off, this kind switched off, or the quiet-hours window covering
 * `now` (the device's local clock). Callers broadcast the result when it
 * is not null; nobody re-checks.
 */
export function notifyFrame(
  settings: NotifySettings,
  kind: NotifyKind,
  body: string,
  session?: string,
  now: Date = new Date(),
): NotifyFrame | null {
  if (!settings.notifications) return null;
  const prefs = settings.notificationPrefs;
  if (prefs !== undefined) {
    if (prefs[KIND_SWITCH[kind]] === false) return null;
    if (isQuietAt(prefs, now)) return null;
  }
  const title =
    kind === "turn_done"
      ? "Roan finished"
      : kind === "job_done"
        ? "Background job ended"
        : kind === "approval"
          ? "Roan needs your approval"
          : "Roan has a question";
  return {
    t: "notify",
    kind,
    title,
    body: clip(body),
    ...(session !== undefined && session.length > 0 ? { session } : {}),
  };
}

/** A turn ended on this device. The body names no content, on purpose. */
export function turnDoneFrame(
  settings: NotifySettings,
  session: string,
  now: Date = new Date(),
): NotifyFrame | null {
  return notifyFrame(settings, "turn_done", "The turn you started is done.", session, now);
}

/** A tool call is waiting on the owner's yes or no. */
export function approvalFrame(
  settings: NotifySettings,
  tool: string,
  session?: string,
  now: Date = new Date(),
): NotifyFrame | null {
  return notifyFrame(settings, "approval", `${tool} is waiting for your answer.`, session, now);
}

/** The agent asked the owner a question and the turn is blocked on it. */
export function questionFrame(
  settings: NotifySettings,
  question: string,
  session?: string,
  now: Date = new Date(),
): NotifyFrame | null {
  return notifyFrame(settings, "question", question, session, now);
}

/** A background job ended on this device, on its own or by failing. */
export function jobDoneFrame(
  settings: NotifySettings,
  job: { readonly id: number; readonly command: string; readonly status: string },
  now: Date = new Date(),
): NotifyFrame | null {
  const verb = job.status === "failed" ? "failed" : "finished";
  return notifyFrame(settings, "job_done", `Job ${String(job.id)} ${verb}: ${job.command}`, undefined, now);
}
