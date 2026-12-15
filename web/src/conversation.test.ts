import { describe, expect, it } from "vitest";

import type { ChainEvent, SessionSummary } from "./chain.js";
import { sessionTree, visibleEvents } from "./conversation.js";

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
