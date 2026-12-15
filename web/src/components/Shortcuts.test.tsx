// @vitest-environment jsdom

/**
 * C21: the shortcuts overlay — what it lists must be the keys the shell
 * actually binds, and every way out (Escape, backdrop, close button) works.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Shortcuts } from "./Shortcuts.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let closed: number;

beforeEach(() => {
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

async function mount(open: boolean): Promise<void> {
  await act(async () => {
    root.render(
      <Shortcuts
        open={open}
        onClose={() => {
          closed += 1;
        }}
      />,
    );
  });
}

describe("Shortcuts", () => {
  it("renders nothing while closed", async () => {
    await mount(false);
    expect(container.textContent).toBe("");
  });

  it("lists the keys the shell binds, palette included", async () => {
    await mount(true);
    const text = container.textContent ?? "";
    expect(text).toContain("Keyboard shortcuts");
    expect(text).toContain("Open the command palette");
    expect(text).toContain("Start a new chat");
    expect(text).toContain("Open settings");
    expect(text).toContain("Send message");
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close help");
  });

  it("Escape, the backdrop and the close button all close it", async () => {
    await mount(true);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(closed).toBe(1);

    const backdrop = container.querySelector(".shortcuts");
    await act(async () => {
      backdrop?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(closed).toBe(2);

    // A click inside the panel is not a backdrop click.
    const panel = container.querySelector(".shortcuts__panel");
    await act(async () => {
      panel?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(closed).toBe(2);

    const button = container.querySelector<HTMLButtonElement>(".shortcuts__close");
    await act(async () => {
      button?.click();
    });
    expect(closed).toBe(3);
  });
});
