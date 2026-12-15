// @vitest-environment jsdom

/**
 * The search jump in the transcript: a target far above the drawn window
 * expands the window until its row exists, highlighted.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Transcript, TRANSCRIPT_WINDOW } from "./Transcript.js";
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
