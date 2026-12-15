// @vitest-environment jsdom

/**
 * C20: the command palette route — Ctrl/Cmd-K opens it, typing filters,
 * arrows + Enter (or a click) run the highlighted action, Escape and the
 * backdrop close it without running anything.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { shellPaletteActions } from "../palette.js";
import { CommandPalette, type CommandAction } from "./CommandPalette.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ACTIONS: readonly CommandAction[] = [
  { id: "new-chat", label: "New chat", hint: "Ctrl/Cmd N" },
  { id: "shortcuts", label: "Keyboard shortcuts", hint: "?" },
  { id: "page:logs", label: "Logs", hint: "what Roan wrote" },
];

let container: HTMLDivElement;
let root: Root;
let ran: string[];
let closed: number;

beforeEach(() => {
  ran = [];
  closed = 0;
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

async function mount(): Promise<void> {
  await act(async () => {
    root.render(
      <CommandPalette
        actions={ACTIONS}
        onRun={(id) => ran.push(id)}
        onClose={() => {
          closed += 1;
        }}
      />,
    );
  });
}

async function key(target: EventTarget, init: KeyboardEventInit): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });
}

function input(): HTMLInputElement {
  const found = container.querySelector("input");
  if (!(found instanceof HTMLInputElement)) throw new Error("palette rendered no input");
  return found;
}

async function type(text: string): Promise<void> {
  const field = input();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("CommandPalette", () => {
  it("stays shut until Ctrl/Cmd-K, then lists every action focused", async () => {
    await mount();
    expect(container.textContent).toBe("");
    await key(window, { key: "k", ctrlKey: true });
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(container.textContent).toContain("New chat");
    expect(container.textContent).toContain("Keyboard shortcuts");
    expect(document.activeElement).toBe(input());
    // The same chord toggles it shut again.
    await key(window, { key: "k", metaKey: true });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(ran).toEqual([]);
  });

  it("filters by label and hint, and Enter runs the highlighted action", async () => {
    await mount();
    await key(window, { key: "k", ctrlKey: true });
    await type("log");
    expect(container.textContent).toContain("Logs");
    expect(container.textContent).not.toContain("New chat");
    await key(input(), { key: "Enter" });
    expect(ran).toEqual(["page:logs"]);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("arrows move the highlight and wrap; a click runs that row", async () => {
    await mount();
    await key(window, { key: "k", ctrlKey: true });
    await key(input(), { key: "ArrowDown" });
    await key(input(), { key: "Enter" });
    expect(ran).toEqual(["shortcuts"]);

    await key(window, { key: "k", ctrlKey: true });
    const row = [...container.querySelectorAll('[role="option"]')].find((entry) =>
      entry.textContent?.includes("Logs"),
    );
    await act(async () => {
      row?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(ran).toEqual(["shortcuts", "page:logs"]);
  });

  it("Escape and the backdrop close without running; no match says so", async () => {
    await mount();
    await key(window, { key: "k", ctrlKey: true });
    await type("zzzz");
    expect(container.textContent).toContain("No matching commands.");
    await key(input(), { key: "Enter" });
    expect(ran).toEqual([]);
    await key(window, { key: "Escape" });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(closed).toBeGreaterThan(0);

    await key(window, { key: "k", ctrlKey: true });
    const backdrop = container.querySelector(".commandpalette");
    await act(async () => {
      backdrop?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(ran).toEqual([]);
  });

  it("the shell's palette actions are unique and reach settings pages", () => {
    const actions = shellPaletteActions();
    const ids = actions.map((action) => action.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("new-chat");
    expect(ids).toContain("shortcuts");
    expect(ids.some((id) => id.startsWith("page:"))).toBe(true);
    for (const action of actions) expect(action.label.trim()).not.toBe("");
  });
});
