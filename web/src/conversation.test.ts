import { describe, expect, it } from "vitest";

import type { ChainEvent, SessionSummary } from "./chain.js";
import { pendingApprovalsBySession, sentPrompts, sessionTree, visibleEvents } from "./conversation.js";

const session = (id: string, branchOf?: { session: string; seq: number }): SessionSummary => ({
  id,
  title: id,
  messages: 1,
  ...(branchOf === undefined ? {} : { branchOf }),
});

describe("the conversation tree (C04)", () => {
  it("nests branches under their parent, orphans stand alone", () => {
    const rows = sessionTree([
      session("a"),
      session("b"),
      session("a-branch", { session: "a", seq: 3 }),
      session("a-branch-2", { session: "a-branch", seq: 5 }),
      session("orphan", { session: "gone", seq: 1 }),
    ]);
    expect(rows.map((row) => [row.session.id, row.depth])).toEqual([
      ["a", 0],
      ["a-branch", 1],
      ["a-branch-2", 2],
      ["b", 0],
      ["orphan", 0],
    ]);
  });

  it("a branch transcript shows the inherited past up to the branch point", () => {
    const event = (seq: number, type: string, data: unknown): ChainEvent =>
      ({ v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "n", ts: seq, type, data }) as ChainEvent;
    const events = [
      event(1, "message", { text: "first", session: "a" }),
      event(2, "assistant", { text: "answer", session: "a" }),
      event(3, "message", { text: "later in a", session: "a" }),
      event(4, "message", { text: "edited", session: "a-branch" }),
    ];
    const sessions = [session("a"), session("a-branch", { session: "a", seq: 2 })];
    const visible = visibleEvents(events, "a-branch", sessions);
    expect(visible.map((entry) => entry.seq)).toEqual([1, 2, 4]);
  });
});

describe("approval cards belong to one conversation", () => {
  const event = (seq: number, type: string, data: unknown): ChainEvent =>
    ({ v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "n", ts: seq, type, data }) as ChainEvent;
  const sessions = [session("a"), session("b")];
  const events = [
    event(1, "message", { text: "hi", session: "a" }),
    event(2, "approval_request", { req: "r1", tool: "run_shell", session: "b" }),
    event(3, "approval_request", { req: "r2", tool: "read_file", session: "a" }),
    event(4, "tool_approval", { req: "r2", tool: "read_file", decision: "allow", session: "a" }),
    // Legacy, untagged: belongs to the oldest session, like old messages.
    event(5, "approval_request", { req: "r3", tool: "web_fetch" }),
  ];

  it("visibleEvents keeps another session's approval card out of this chat", () => {
    expect(visibleEvents(events, "a", sessions).map((entry) => entry.seq)).toEqual([1, 3, 4, 5]);
    expect(visibleEvents(events, "b", sessions).map((entry) => entry.seq)).toEqual([2]);
  });

  it("pendingApprovalsBySession badges the waiting chats and drops answered ones", () => {
    const counts = pendingApprovalsBySession(events, sessions);
    expect(counts.get("b")).toBe(1);
    // r2 was answered; only the legacy r3 is still open in a.
    expect(counts.get("a")).toBe(1);

    const answered = [
      ...events,
      event(6, "tool_approval", { req: "r1", tool: "run_shell", decision: "deny", session: "b" }),
      // A reset is not an answer and must not close a waiting card.
      event(7, "tool_approval", { tool: "web_fetch", decision: "reset" }),
    ];
    const after = pendingApprovalsBySession(answered, sessions);
    expect(after.get("b")).toBeUndefined();
    expect(after.get("a")).toBe(1);
  });
});

describe("sent prompts for ArrowUp recall", () => {
  it("recalls the words as typed, without placeholders or consecutive repeats", () => {
    const event = (seq: number, type: string, data: unknown): ChainEvent =>
      ({ v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "n", ts: seq, type, data }) as ChainEvent;
    const events = [
      event(1, "message", { text: "expanded prompt", typed: "/review src", session: "a" }),
      event(2, "assistant", { text: "answer", session: "a" }),
      event(3, "message", { text: "[attachment]", session: "a", attachments: [{ name: "a.log", content: "x" }] }),
      event(4, "message", { text: "again", session: "a" }),
      event(5, "message", { text: "again", session: "a" }),
      event(6, "message", { text: "[image]", session: "a" }),
    ];
    expect(sentPrompts(events)).toEqual(["/review src", "again"]);
  });
});
