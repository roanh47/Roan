import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Event, EventType } from "../protocol/types.js";
import { historyFromEvents } from "./history.js";

let seq = 0;
function event(type: EventType, data: unknown, id = `e${String(seq)}`): Event {
  seq += 1;
  return { v: 1, chain: "chain-1", seq, id, node: "node-1", ts: seq, type, data };
}

describe("history replay", () => {
  it("replays user, assistant and tool results in chain order", () => {
    const messages = historyFromEvents([
      event("message", { text: "hi" }),
      event("assistant", { text: "hello" }),
      event("tool_result", { name: "read_file", ok: true, output: "contents" }, "t1"),
      event("assistant", { text: "done" }),
    ]);
    assert.deepEqual(messages, [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
      { role: "tool", tool_call_id: "replay-t1", name: "read_file", content: "contents" },
      { role: "assistant", content: "done" },
    ]);
  });

  it("tool calls and non-conversation events are not replayed", () => {
    const messages = historyFromEvents([
      event("tool_call", { name: "read_file", args: { path: "x" } }),
      event("session", { id: "s1" }),
      event("env", { config: {} }),
      event("error", { message: "boom" }),
      event("turn_start", {}),
      event("reasoning", { text: "thinking" }),
    ]);
    assert.deepEqual(messages, []);
  });

  it("empty and malformed message data is skipped, never crashes replay", () => {
    const messages = historyFromEvents([
      event("message", { text: "" }),
      event("message", { text: 42 }),
      event("message", null),
      event("message", "raw string"),
      event("assistant", {}),
      event("assistant", { text: null }),
      event("message", { text: "kept" }),
    ]);
    assert.deepEqual(messages, [{ role: "user", content: "kept" }]);
  });

  it("a malformed tool result still replays with safe defaults", () => {
    const messages = historyFromEvents([
      event("tool_result", null, "a"),
      event("tool_result", { name: 7, output: ["x"] }, "b"),
      event("tool_result", { name: "run_shell", output: "" }, "c"),
    ]);
    assert.deepEqual(messages, [
      { role: "tool", tool_call_id: "replay-a", name: "tool", content: "" },
      { role: "tool", tool_call_id: "replay-b", name: "tool", content: "" },
      { role: "tool", tool_call_id: "replay-c", name: "run_shell", content: "" },
    ]);
  });

  it("text attachments ride along with the replayed user message", () => {
    const messages = historyFromEvents([
      event("message", {
        text: "see this",
        attachments: [{ name: "notes.txt", content: "file body" }],
      }),
    ]);
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.role, "user");
    assert.match(String(messages[0]?.content), /see this/);
    assert.match(String(messages[0]?.content), /file body/);
  });

  it("an attachment-only message is not dropped as empty", () => {
    const messages = historyFromEvents([
      event("message", {
        text: "",
        attachments: [{ name: "notes.txt", content: "only the file" }],
      }),
    ]);
    assert.equal(messages.length, 1);
    assert.match(String(messages[0]?.content), /only the file/);
  });

  it("an empty chain replays to no messages", () => {
    assert.deepEqual(historyFromEvents([]), []);
  });
});
