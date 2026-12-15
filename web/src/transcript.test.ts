import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { buildRows, Transcript } from "./components/Transcript.js";
import type { ChainEvent } from "./chain.js";

let seq = 0;
function ev(type: ChainEvent["type"], data: Record<string, unknown> = {}, ts?: number): ChainEvent {
  seq += 1;
  return { id: `e${String(seq)}`, seq, ts: ts ?? seq, node: "pc", type, data, v: 1, chain: "c" };
}

describe("buildRows", () => {
  test("assistant rows carry the seq of their first event", () => {
    const message = ev("message", { text: "hi" });
    const assistant = ev("assistant", { text: "a" });
    const rows = buildRows([message, assistant], "pc");
    const answer = rows.find((row) => row.kind === "assistant");
    // The assistant event's own seq, not a literal: `ev` counts across the
    // file, so a literal only holds when this test runs first.
    expect(answer !== undefined && answer.kind === "assistant" ? answer.seq : null).toBe(assistant.seq);
  });

  test("streamed assistant events stay one block", () => {
    const rows = buildRows(
      [ev("message", { text: "hi" }), ev("assistant", { text: "one" }), ev("assistant", { text: "two" })],
      "pc",
    );
    const answers = rows.filter((row) => row.kind === "assistant");
    expect(answers.length).toBe(1);
    expect(answers[0]?.kind === "assistant" ? answers[0].text : "").toBe("one\ntwo");
  });

  test("only the last answer of a conversation carries the actions", () => {
    const rows = buildRows(
      [
        ev("message", { text: "q1" }),
        ev("assistant", { text: "a1" }),
        ev("message", { text: "q2" }),
        ev("assistant", { text: "a2" }),
      ],
      "pc",
    );
    const answers = rows.filter((row) => row.kind === "assistant");
    expect(answers.length).toBe(2);
    expect(answers[0]?.kind === "assistant" ? answers[0].actions : null).toBe(false);
    expect(answers[1]?.kind === "assistant" ? answers[1].actions : null).toBe(true);
  });

  test("three tools in a row collapse into one internal-steps toggle", () => {
    const rows = buildRows(
      [
        ev("message", { text: "go" }),
        ev("tool_call", { name: "memory" }),
        ev("tool_result", { name: "memory", ok: true, output: "1" }),
        ev("tool_call", { name: "skills" }),
        ev("tool_result", { name: "skills", ok: true, output: "2" }),
        ev("tool_call", { name: "exec" }),
        ev("tool_result", { name: "exec", ok: true, output: "3" }),
      ],
      "pc",
    );
    expect(rows.length).toBe(2);
    const steps = rows[1];
    expect(steps !== undefined && steps.kind === "steps" ? steps.tools.length : null).toBe(3);
  });

  test("two tools stay individual pills", () => {
    const rows = buildRows(
      [
        ev("message", { text: "go" }),
        ev("tool_call", { name: "a" }),
        ev("tool_result", { name: "a", ok: true, output: "1" }),
        ev("tool_call", { name: "b" }),
        ev("tool_result", { name: "b", ok: true, output: "2" }),
      ],
      "pc",
    );
    expect(rows.filter((row) => row.kind === "tool").length).toBe(2);
    expect(rows.some((row) => row.kind === "steps")).toBe(false);
  });

  test("a steps group does not swallow the answer that follows", () => {
    const rows = buildRows(
      [
        ev("message", { text: "go" }),
        ev("tool_call", { name: "a" }),
        ev("tool_result", { name: "a", ok: true, output: "1" }),
        ev("tool_call", { name: "b" }),
        ev("tool_result", { name: "b", ok: true, output: "2" }),
        ev("tool_call", { name: "c" }),
        ev("tool_result", { name: "c", ok: true, output: "3" }),
        ev("assistant", { text: "done" }),
      ],
      "pc",
    );
    const kinds = rows.map((row) => row.kind);
    expect(kinds).toEqual(["user", "steps", "assistant"]);
  });

  test("two tool groups in one turn each stay their own toggle", () => {
    const rows = buildRows(
      [
        ev("message", { text: "go" }),
        ev("tool_call", { name: "a" }),
        ev("tool_result", { name: "a", ok: true, output: "1" }),
        ev("assistant", { text: "mid" }),
        ev("tool_call", { name: "b" }),
        ev("tool_result", { name: "b", ok: true, output: "2" }),
        ev("tool_call", { name: "c" }),
        ev("tool_result", { name: "c", ok: true, output: "3" }),
        ev("tool_call", { name: "d" }),
        ev("tool_result", { name: "d", ok: true, output: "4" }),
      ],
      "pc",
    );
    expect(rows.filter((row) => row.kind === "steps").length).toBe(1);
    expect(rows.filter((row) => row.kind === "tool").length).toBe(1);
  });
});

describe("turn usage", () => {
  test("the usage on turn_end lands under the answer it closed", () => {
    const rows = buildRows(
      [
        ev("message", { text: "hi" }),
        ev("assistant", { text: "answer" }),
        ev("turn_end", { reason: "released", usage: { input: 1234, output: 567 } }),
      ],
      "pc",
    );
    const answer = rows.find((row) => row.kind === "assistant");
    expect(answer !== undefined && answer.kind === "assistant" ? answer.usage : null).toEqual({
      input: 1234,
      output: 567,
    });
  });

  test("a turn_end without usage adds nothing to the row", () => {
    const rows = buildRows(
      [ev("message", { text: "hi" }), ev("assistant", { text: "answer" }), ev("turn_end", { reason: "released" })],
      "pc",
    );
    const answer = rows.find((row) => row.kind === "assistant");
    expect(answer !== undefined && answer.kind === "assistant" ? answer.usage : "missing").toBeUndefined();
  });

  test("the price on turn_end lands on the answer row", () => {
    const rows = buildRows(
      [
        ev("message", { text: "hi" }),
        ev("assistant", { text: "answer" }),
        ev("turn_end", { reason: "completed", usage: { input: 100, output: 20 }, costUsd: 0.0081 }),
      ],
      "pc",
    );
    const answer = rows.find((row) => row.kind === "assistant");
    expect(answer !== undefined && answer.kind === "assistant" ? answer.costUsd : null).toBe(0.0081);
  });

  test("the line under the answer is the formatted cost", () => {
    // `createElement` rather than JSX: this file is `.ts`, and the point is the
    // markup, not the syntax.
    const html = renderToStaticMarkup(
      createElement(Transcript, {
        events: [
          ev("message", { text: "hi" }),
          ev("assistant", { text: "answer" }),
          ev("turn_end", { reason: "released", usage: { input: 1234, output: 567 }, costUsd: 0.0081 }),
        ],
        pending: [],
        node: "pc",
      }),
    );
    expect(html).toContain("1,801 tok");
    expect(html).toContain("$0.0081");
    expect(html).toContain("1,234 input tokens");
  });
});

describe("thought block (C23)", () => {
  test("a reasoning event becomes a thought row before the answer", () => {
    const rows = buildRows(
      [
        ev("message", { text: "hi" }),
        ev("reasoning", { text: "first I look, then I answer" }),
        ev("assistant", { text: "the answer" }),
      ],
      "pc",
    );
    expect(rows.map((row) => row.kind)).toEqual(["user", "thought", "assistant"]);
    const thought = rows[1];
    expect(thought !== undefined && thought.kind === "thought" ? thought.text : null).toBe(
      "first I look, then I answer",
    );
  });

  test("blank reasoning leaves no block", () => {
    const rows = buildRows(
      [ev("message", { text: "hi" }), ev("reasoning", { text: "  \n " }), ev("assistant", { text: "a" })],
      "pc",
    );
    expect(rows.some((row) => row.kind === "thought")).toBe(false);
  });

  test("the thought renders folded shut under its own summary", () => {
    const html = renderToStaticMarkup(
      createElement(Transcript, {
        events: [
          ev("message", { text: "hi" }),
          ev("reasoning", { text: "quiet thinking" }),
          ev("assistant", { text: "the answer" }),
        ],
        pending: [],
        node: "pc",
      }),
    );
    expect(html).toContain('<details class="thought"');
    expect(html).not.toContain('<details class="thought" open');
    expect(html).toContain("<summary");
    expect(html).toContain("Thought</summary>");
    expect(html).toContain("quiet thinking");
    expect(html.indexOf("quiet thinking")).toBeLessThan(html.indexOf("the answer"));
  });
});

describe("transcript windowing", () => {
  function manyMessages(count: number): ChainEvent[] {
    return Array.from({ length: count }, (_, i) => ({
      id: `m-${i}`,
      seq: i + 1,
      ts: i,
      node: "pc",
      type: "message" as const,
      data: { text: `message ${i}` },
      v: 1 as const,
      chain: "c",
    }));
  }

  test("a long session draws only the tail, with the hidden count named", () => {
    const html = renderToStaticMarkup(
      createElement(Transcript, { events: manyMessages(500), pending: [], node: "pc" }),
    );
    expect(html).toContain("Show earlier messages (300 hidden)");
    expect(html).toContain("message 499");
    expect(html).not.toContain("message 0<");
    expect(html.match(/bubble--out/g)?.length).toBe(200);
  });

  test("an unresolved approval is never hidden behind the window", () => {
    const events: ChainEvent[] = [
      {
        id: "ap-1", seq: 1, ts: 0, node: "pc", type: "approval_request",
        data: { req: "r1", tool: "run_shell" }, v: 1, chain: "c",
      },
      ...manyMessages(500).map((event) => ({ ...event, seq: event.seq + 1 })),
    ];
    const html = renderToStaticMarkup(
      createElement(Transcript, { events, pending: [], node: "pc", onApprove: () => undefined }),
    );
    expect(html).toContain("Roan asks to use run_shell");
    expect(html).toContain("Approve");
  });

  test("approval answers resolve by request, legacy answers by tool", () => {
    const rows = buildRows(
      [
        ev("approval_request", { req: "r1", tool: "run_shell" }),
        ev("approval_request", { req: "r2", tool: "run_shell" }),
        ev("tool_approval", { req: "r1", tool: "run_shell", decision: "deny" }),
      ],
      "pc",
    );
    const cards = rows.filter((row) => row.kind === "approval");
    expect(cards.map((row) => (row.kind === "approval" ? row.resolved : null))).toEqual(["deny", null]);
    const legacy = buildRows(
      [
        ev("approval_request", { req: "r1", tool: "run_shell" }),
        ev("approval_request", { req: "r2", tool: "read_file" }),
        ev("tool_approval", { tool: "run_shell", decision: "allow" }),
      ],
      "pc",
    );
    const legacyCards = legacy.filter((row) => row.kind === "approval");
    expect(legacyCards.map((row) => (row.kind === "approval" ? row.resolved : null))).toEqual(["allow", null]);
  });
});
