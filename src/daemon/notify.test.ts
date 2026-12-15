import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { approvalFrame, jobDoneFrame, questionFrame, turnDoneFrame } from "./notify.js";

const on = { notifications: true };
const off = { notifications: false };

describe("notify frames", () => {
  it("a finished turn notifies with its session, and no transcript text", () => {
    const frame = turnDoneFrame(on, "session-1");
    assert.equal(frame?.t, "notify");
    assert.equal(frame?.kind, "turn_done");
    assert.equal(frame?.session, "session-1");
    assert.ok(!(frame?.body ?? "").includes("session-1"));
  });

  it("the synced switch off means no frame at all, for every kind", () => {
    assert.equal(turnDoneFrame(off, "s"), null);
    assert.equal(approvalFrame(off, "run_shell"), null);
    assert.equal(questionFrame(off, "which one?"), null);
    assert.equal(jobDoneFrame(off, { id: 1, command: "make", status: "exited" }), null);
  });

  it("an approval names the tool that is waiting", () => {
    const frame = approvalFrame(on, "run_shell");
    assert.equal(frame?.kind, "approval");
    assert.match(frame?.body ?? "", /run_shell/);
  });

  it("a job ending says whether it finished or failed", () => {
    assert.match(jobDoneFrame(on, { id: 2, command: "npm test", status: "exited" })?.body ?? "", /finished/);
    assert.match(jobDoneFrame(on, { id: 2, command: "npm test", status: "failed" })?.body ?? "", /failed/);
  });

  it("a long question is clipped for the lock screen", () => {
    const frame = questionFrame(on, "word ".repeat(100));
    assert.ok((frame?.body.length ?? 0) <= 140);
  });
});
