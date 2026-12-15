import { describe, expect, it } from "vitest";

import type { ChainEvent, SessionSummary } from "./chain.js";
import { countOccurrences, jumpWindowSize, makeSnippet, searchSessions, SessionSearchIndex, targetRowIndex } from "./search.js";

const event = (seq: number, type: string, data: unknown): ChainEvent =>
  ({ v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "n", ts: seq, type, data }) as ChainEvent;
const session = (id: string, title: string): SessionSummary => ({ id, title, messages: 1 });

const events = [
  event(1, "message", { text: "the disk filled up again", session: "a" }),
  event(2, "assistant", { text: "Disk usage is at 98 percent.", session: "a" }),
  event(3, "message", { text: "unrelated words", session: "b" }),
  event(4, "message", {
    text: "[attachment]",
    session: "old",
    attachments: [{ name: "server.log", content: "disk error on sda1" }],
  }),
  event(5, "message", { text: "disk disk disk", session: "b" }),
];
const sessions = [session("a", "Storage chat"), session("b", "Disk plans")];
const archived = [session("old", "Old incident")];

describe("searching conversations", () => {
  it("counts matches, snippets the first and names its message", () => {
    const hits = searchSessions(events, sessions, archived, "disk");
    const byId = new Map(hits.map((hit) => [hit.sessionId, hit]));
    // Title (1) + three in the message.
    expect(byId.get("b")?.matchCount).toBe(4);
    expect(byId.get("b")?.targetSeq).toBe(5);
    expect(byId.get("b")?.snippet).toContain("disk disk disk");
    expect(byId.get("a")?.matchCount).toBe(2);
    expect(byId.get("a")?.targetSeq).toBe(1);
    expect(byId.get("a")?.snippet).toContain("the disk filled up");
  });

  it("searches archived chats and attached file content", () => {
    const hits = searchSessions(events, sessions, archived, "sda1");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.sessionId).toBe("old");
    expect(hits[0]?.archived).toBe(true);
    expect(hits[0]?.targetSeq).toBe(4);
    expect(hits[0]?.snippet).toContain("server.log");
  });

  it("ranks the most recent match first and title-only hits last", () => {
    const hits = searchSessions(events, sessions, archived, "disk");
    expect(hits.map((hit) => hit.sessionId)).toEqual(["b", "old", "a"]);
    const titleOnly = searchSessions(events, sessions, archived, "storage");
    expect(titleOnly[0]?.targetSeq).toBeNull();
    expect(titleOnly[0]?.snippet).toContain("Storage chat");
    expect(searchSessions(events, sessions, archived, "  ")).toEqual([]);
    expect(searchSessions(events, sessions, archived, "absent")).toEqual([]);
  });
});

describe("snippet and counting", () => {
  it("collapses whitespace and marks where it cut", () => {
    const text = `${"word ".repeat(30)}needle${" word".repeat(30)}`;
    const snippet = makeSnippet(text, "needle", 10);
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet).toContain("needle");
    expect(countOccurrences("aaaa", "aa")).toBe(2);
    expect(countOccurrences("abc", "")).toBe(0);
  });
});

describe("jump targeting", () => {
  it("lands on the exact row, or the merged row before a fragment", () => {
    expect(targetRowIndex([1, 4, 9], 4)).toBe(1);
    expect(targetRowIndex([1, 4, 9], 6)).toBe(1);
    expect(targetRowIndex([1, 4, 9], 0)).toBe(-1);
    expect(targetRowIndex([], 3)).toBe(-1);
  });

  it("grows the window to show the target with context, never shrinks", () => {
    // 500 rows, target at index 10: window must reach back to index 7.
    expect(jumpWindowSize(500, 10, 200)).toBe(493);
    expect(jumpWindowSize(500, 490, 200)).toBe(200);
    expect(jumpWindowSize(500, -1, 200)).toBe(200);
  });
});

describe("incremental index", () => {
  it("agrees with the one-shot search, phrases included", () => {
    const index = new SessionSearchIndex();
    index.update(events);
    for (const query of ["disk", "disk filled", "sda1", "storage", "absent", "disk disk"]) {
      expect(index.search(sessions, archived, query)).toEqual(
        searchSessions(events, sessions, archived, query),
      );
    }
  });

  it("indexes only appended events and rebuilds on a different prefix", () => {
    const index = new SessionSearchIndex();
    index.update(events.slice(0, 2));
    expect(index.search(sessions, archived, "sda1")).toEqual([]);
    index.update(events);
    expect(index.search(sessions, archived, "sda1")[0]?.sessionId).toBe("old");
    const replaced = [event(1, "message", { text: "fresh start", session: "a" })];
    index.update(replaced);
    expect(index.search(sessions, archived, "disk").map((hit) => hit.sessionId)).toEqual(["b"]);
    expect(index.search(sessions, archived, "fresh")[0]?.targetSeq).toBe(1);
  });

  it("counts a partial word inside tokens exactly", () => {
    const index = new SessionSearchIndex();
    index.update(events);
    // "dis" occurs in disk x (1 title? no) — compare against the scan.
    expect(index.search(sessions, archived, "dis")).toEqual(
      searchSessions(events, sessions, archived, "dis"),
    );
  });
});
