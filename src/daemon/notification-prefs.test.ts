import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_NOTIFICATION_PREFS,
  isQuietAt,
  parseNotificationPrefs,
  type NotificationPrefs,
} from "./notification-prefs.js";
import { approvalFrame, jobDoneFrame, questionFrame, turnDoneFrame } from "./notify.js";

const prefs = (patch: Partial<NotificationPrefs>): NotificationPrefs => ({
  ...DEFAULT_NOTIFICATION_PREFS,
  ...patch,
});
/** A local time on an arbitrary day; quiet hours read the local clock. */
const at = (hours: number, minutes = 0): Date => new Date(2026, 11, 15, hours, minutes);

describe("notification prefs parsing", () => {
  it("defaults to every kind on and no quiet window", () => {
    assert.deepEqual(parseNotificationPrefs(undefined), DEFAULT_NOTIFICATION_PREFS);
    assert.deepEqual(parseNotificationPrefs("nope"), DEFAULT_NOTIFICATION_PREFS);
  });

  it("only a literal false turns a kind off", () => {
    const parsed = parseNotificationPrefs({ turnDone: false, jobDone: "false", question: 0 });
    assert.equal(parsed.turnDone, false);
    assert.equal(parsed.jobDone, true);
    assert.equal(parsed.question, true);
  });

  it("a malformed or half quiet window means no window", () => {
    assert.equal(parseNotificationPrefs({ quietStart: "23:00" }).quietStart, null);
    assert.equal(
      parseNotificationPrefs({ quietStart: "25:00", quietEnd: "07:00" }).quietEnd,
      null,
    );
    const ok = parseNotificationPrefs({ quietStart: "23:00", quietEnd: "07:00" });
    assert.equal(ok.quietStart, "23:00");
    assert.equal(ok.quietEnd, "07:00");
  });
});

describe("quiet hours", () => {
  it("a same-day window is start-inclusive, end-exclusive", () => {
    const lunch = prefs({ quietStart: "12:00", quietEnd: "13:00" });
    assert.equal(isQuietAt(lunch, at(11, 59)), false);
    assert.equal(isQuietAt(lunch, at(12, 0)), true);
    assert.equal(isQuietAt(lunch, at(12, 59)), true);
    assert.equal(isQuietAt(lunch, at(13, 0)), false);
  });

  it("a window across midnight covers both sides of it", () => {
    const night = prefs({ quietStart: "23:00", quietEnd: "07:00" });
    assert.equal(isQuietAt(night, at(22, 59)), false);
    assert.equal(isQuietAt(night, at(23, 30)), true);
    assert.equal(isQuietAt(night, at(0, 30)), true);
    assert.equal(isQuietAt(night, at(6, 59)), true);
    assert.equal(isQuietAt(night, at(7, 0)), false);
    assert.equal(isQuietAt(night, at(12, 0)), false);
  });

  it("equal start and end is no window, not a silent day", () => {
    const none = prefs({ quietStart: "08:00", quietEnd: "08:00" });
    assert.equal(isQuietAt(none, at(8, 0)), false);
    assert.equal(isQuietAt(DEFAULT_NOTIFICATION_PREFS, at(3, 0)), false);
  });
});

describe("the notify gate with preferences", () => {
  it("each kind has its own switch", () => {
    const settings = {
      notifications: true,
      notificationPrefs: prefs({ turnDone: false, approval: false }),
    };
    assert.equal(turnDoneFrame(settings, "s"), null);
    assert.equal(approvalFrame(settings, "run_shell"), null);
    assert.notEqual(questionFrame(settings, "which one?"), null);
    assert.notEqual(jobDoneFrame(settings, { id: 1, command: "make", status: "exited" }), null);
  });

  it("quiet hours silence every kind, approvals included", () => {
    const settings = {
      notifications: true,
      notificationPrefs: prefs({ quietStart: "23:00", quietEnd: "07:00" }),
    };
    const night = at(2, 0);
    assert.equal(turnDoneFrame(settings, "s", night), null);
    assert.equal(approvalFrame(settings, "run_shell", "s", night), null);
    assert.equal(questionFrame(settings, "which one?", "s", night), null);
    assert.equal(
      jobDoneFrame(settings, { id: 1, command: "make", status: "exited" }, night),
      null,
    );
    // Outside the window the same settings notify again.
    assert.notEqual(turnDoneFrame(settings, "s", at(12, 0)), null);
    // And the master switch still wins over everything.
    assert.equal(
      turnDoneFrame(
        { notifications: false, notificationPrefs: settings.notificationPrefs },
        "s",
        at(12, 0),
      ),
      null,
    );
  });
});
