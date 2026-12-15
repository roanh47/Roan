import { describe, expect, test } from "vitest";
import type { ChainEvent } from "./chain.js";
import { sessionRecap } from "./recap.js";

let seq = 0;
function event(type: ChainEvent["type"], data: unknown, ts = 1_000 + seq): ChainEvent {
  seq++;
  return { v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "n", ts, type, data };
}

describe("session recap (C06)", () => {
  test("folds asks, tools, failures and the last answer for one session only", () => {
    seq = 0;
    const events = [
      event("message", { session: "s1", text: "fix the parser please" }),
      event("tool_call", { name: "read_file", args: {} }),
      event("tool_call", { name: "run_shell", args: {} }),
      event("tool_result", { name: "run_shell", ok: false, output: "boom" }),
      event("assistant", { session: "s1", text: "The parser is fixed; tests pass." }),
      event("message", { session: "s2", text: "unrelated chat" }),
      event("tool_call", { name: "web_search", args: {} }),
      event("assistant", { session: "s2", text: "Other answer." }),
      event("message", { session: "s1", typed: "now the lexer", text: "expanded prompt" }),
      event("error", { message: "provider fell over" }),
      event("assistant", { session: "s1", text: "Lexer done too." }),
    ];
    const recap = sessionRecap(events, "s1");
    expect(recap?.userMessages).toBe(2);
    expect(recap?.assistantMessages).toBe(2);
    expect(recap?.topics).toEqual(["fix the parser please", "now the lexer"]);
    expect(recap?.tools).toEqual([
      { name: "read_file", count: 1 },
      { name: "run_shell", count: 1 },
    ]);
    expect(recap?.failures).toBe(2);
    expect(recap?.lastAnswer).toBe("Lexer done too.");
    expect(recap?.summary).toBeNull();
  });

  test("a compaction summary rides along; empty and unknown sessions recap to null", () => {
    seq = 0;
    const events = [
      event("message", { session: "s1", text: "long chat" }),
      event("compaction", { session: "s1", summary: "They built a parser.", covers: 3 }),
      event("compaction", { session: "s2", summary: "Not this one.", covers: 1 }),
    ];
    expect(sessionRecap(events, "s1")?.summary).toBe("They built a parser.");
    expect(sessionRecap(events, "nope")).toBeNull();
    expect(sessionRecap(events, null)).toBeNull();
    expect(sessionRecap([], "s1")).toBeNull();
  });

  test("topics dedupe and clip; malformed events are skipped, never fatal", () => {
    seq = 0;
    const events = [
      event("message", { session: "s1", text: "same question" }),
      event("message", { session: "s1", text: "same question" }),
      event("message", { session: "s1", text: "x".repeat(300) }),
      event("tool_call", null),
      event("assistant", { session: "s1", text: 42 }),
    ];
    const recap = sessionRecap(events, "s1");
    expect(recap?.topics).toHaveLength(2);
    expect(recap?.topics[1]?.length).toBeLessThanOrEqual(90);
    expect(recap?.tools).toEqual([]);
  });
});
