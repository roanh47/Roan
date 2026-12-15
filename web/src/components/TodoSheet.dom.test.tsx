// @vitest-environment jsdom

/** The task board: To do / Doing / Done columns, moves call back. */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { TodoSheet } from "./TodoSheet.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("TodoSheet board", () => {
  it("groups tasks into columns and moves them", async () => {
    const started: number[] = [];
    const toggled: [number, boolean][] = [];
    await act(async () => {
      root.render(
        <TodoSheet
          tasks={[
            { id: 1, text: "plan", done: true, doing: false },
            { id: 2, text: "build", done: false, doing: true },
            { id: 3, text: "ship", done: false, doing: false },
          ]}
          onToggle={(id, done) => toggled.push([id, done])}
          onStart={(id) => started.push(id)}
          onRemove={() => undefined}
          onClear={() => undefined}
          onClose={() => undefined}
        />,
      );
    });
    const columns = [...container.querySelectorAll("section")].map((s) => s.getAttribute("aria-label"));
    expect(columns).toEqual(["To do", "Doing", "Done"]);
    const start = container.querySelector<HTMLButtonElement>('[aria-label="Start ship"]');
    if (start === null) throw new Error("no Start button");
    await act(async () => start.click());
    expect(started).toEqual([3]);
    const done = [...container.querySelectorAll("button")].find((b) => b.textContent === "Done");
    if (done === undefined) throw new Error("no Done button");
    await act(async () => done.click());
    expect(toggled).toEqual([[2, true]]);
  });
});
