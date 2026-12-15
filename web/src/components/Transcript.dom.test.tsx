// @vitest-environment jsdom

/**
 * The search jump in the transcript: a target far above the drawn window
 * expands the window until its row exists, highlighted.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { groupPositions, messageTime, Transcript, TRANSCRIPT_WINDOW } from "./Transcript.js";
import type { ChainEvent } from "../chain.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe("jump to a searched message", () => {
  it("expands the earlier window and highlights the target row", async () => {
    const total = TRANSCRIPT_WINDOW + 80;
    const events: ChainEvent[] = Array.from({ length: total }, (_, index) => ({
      v: 1,
      chain: "c",
      seq: index + 1,
      id: `e${String(index + 1)}`,
      node: "n",
      ts: index + 1,
      type: index % 2 === 0 ? "message" : "assistant",
      data: { text: index === 4 ? "the needle message" : `message ${String(index + 1)}`, session: "a" },
    }));
    const tree = (jumpTarget: { seq: number; at: number } | null) => (
      <Transcript events={events} pending={[]} node="n" jumpTarget={jumpTarget} />
    );
    await act(async () => {
      root.render(tree(null));
    });
    // The needle is above the drawn window: not in the DOM yet.
    expect(container.textContent).not.toContain("the needle message");
    expect(container.textContent).toContain("Show earlier messages");

    await act(async () => {
      root.render(tree({ seq: 5, at: 1 }));
    });
    expect(container.textContent).toContain("the needle message");
    const highlighted = container.querySelector(".transcript__target");
    expect(highlighted?.textContent).toContain("the needle message");
  });
});

describe("message actions", () => {
  it("copies user messages and tool output, and retries a failed turn", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => copied.push(text) },
      configurable: true,
    });
    const retries: number[] = [];
    const events: ChainEvent[] = [
      { v: 1, chain: "c", seq: 1, id: "e1", node: "n", ts: 1, type: "message", data: { text: "run the thing", session: "a" } },
      { v: 1, chain: "c", seq: 2, id: "e2", node: "n", ts: 2, type: "tool_call", data: { name: "run_shell", args: { command: "ls" }, session: "a" } },
      { v: 1, chain: "c", seq: 3, id: "e3", node: "n", ts: 3, type: "tool_result", data: { name: "run_shell", ok: true, output: "file.txt", session: "a" } },
      { v: 1, chain: "c", seq: 4, id: "e4", node: "n", ts: 4, type: "error", data: { message: "provider is down", session: "a" } },
    ];
    await act(async () => {
      root.render(
        <Transcript events={events} pending={[]} node="n" onRetry={(seq) => retries.push(seq)} />,
      );
    });
    const button = (label: string) =>
      [...container.querySelectorAll("button")].find((entry) => entry.textContent === label);
    await act(async () => {
      button("Copy message")?.click();
    });
    await act(async () => {
      button("Copy output")?.click();
    });
    expect(copied).toEqual(["run the thing", "file.txt"]);
    await act(async () => {
      button("Retry")?.click();
    });
    expect(retries).toEqual([4]);
  });

  it("offers no retry when no user message precedes the error", async () => {
    const events: ChainEvent[] = [
      { v: 1, chain: "c", seq: 1, id: "e1", node: "n", ts: 1, type: "error", data: { message: "busy elsewhere", session: "a" } },
    ];
    await act(async () => {
      root.render(<Transcript events={events} pending={[]} node="n" onRetry={() => undefined} />);
    });
    expect(container.textContent).toContain("busy elsewhere");
    expect(container.textContent).not.toContain("Retry");
  });
});

describe("iMessage bubbles", () => {
  it("groups same-side messages, stamps the group, types, and tapbacks honestly", async () => {
    const now = Date.now();
    const events: ChainEvent[] = [
      { v: 1, chain: "c", seq: 1, id: "e1", node: "n", ts: now - 120_000, type: "message", data: { text: "first", session: "a" } },
      { v: 1, chain: "c", seq: 2, id: "e2", node: "n", ts: now - 60_000, type: "message", data: { text: "second", session: "a" } },
      { v: 1, chain: "c", seq: 3, id: "e3", node: "n", ts: now, type: "assistant", data: { text: "answer", session: "a" } },
    ];
    await act(async () => {
      root.render(<Transcript events={events} pending={[]} node="n" />);
    });
    const out = [...container.querySelectorAll(".bubble--out")];
    expect(out.map((node) => node.getAttribute("data-group"))).toEqual(["first", "last"]);
    expect(container.querySelector(".bubble--in")?.getAttribute("data-group")).toBe("single");
    expect(container.querySelectorAll("time.bubble__time")).toHaveLength(2);
    const heart = [...container.querySelectorAll("button")].find(
      (entry) => entry.getAttribute("aria-label") === "React ♥ on this device only",
    );
    expect(heart?.getAttribute("title")).toContain("does not sync yet");
    await act(async () => { heart?.click(); });
    expect(heart?.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector(".bubble__reaction")?.textContent).toBe("♥");

    await act(async () => {
      root.render(<Transcript events={[...events.slice(0, 2), { v: 1, chain: "c", seq: 4, id: "e4", node: "n", ts: now, type: "turn_start", data: { session: "a" } }]} pending={[]} node="n" />);
    });
    expect(container.querySelector('[aria-label="Roan is typing"]')).not.toBeNull();
  });

  it("positions and timestamps are pure and bounded", () => {
    const rows = [
      { kind: "user", key: "a", seq: 1, ts: 1_000, text: "a", images: [], attachmentNames: [] },
      { kind: "user", key: "b", seq: 2, ts: 2_000, text: "b", images: [], attachmentNames: [] },
      { kind: "assistant", key: "c", seq: 3, ts: 3_000, text: "c", actions: true },
    ] as Parameters<typeof groupPositions>[0];
    expect([...groupPositions(rows).values()]).toEqual(["first", "last", "single"]);
    expect(messageTime(0)).toBe("");
    expect(messageTime(Date.now())).not.toBe("");
  });
});
