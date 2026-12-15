// @vitest-environment jsdom

/**
 * The modal keyboard contract in a real DOM: focus moves in on open, Tab
 * cycles inside instead of walking into the page behind, Escape closes,
 * and focus returns to the opener. Checked on the overlays that share
 * useModalFocus — shortcuts help, the task sheet, the command palette.
 */

import { act, useState } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CommandPalette } from "./CommandPalette.js";
import { Shortcuts } from "./Shortcuts.js";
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
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

function key(init: KeyboardEventInit): void {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
  );
}

function opener(): HTMLButtonElement {
  const element = container.querySelector<HTMLButtonElement>(".opener");
  if (element === null) throw new Error("no opener rendered");
  return element;
}

describe("shortcuts help", () => {
  function Harness(): ReactElement {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" className="opener" onClick={() => setOpen(true)}>
          Open help
        </button>
        <Shortcuts open={open} onClose={() => setOpen(false)} />
      </>
    );
  }

  it("takes focus, traps Tab, closes on Escape and returns focus", async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    opener().focus();
    await act(async () => {
      opener().click();
    });
    const close = container.querySelector<HTMLButtonElement>(".shortcuts__close");
    expect(document.activeElement).toBe(close);
    // Tab from the only control stays on it instead of leaving the dialog.
    await act(async () => {
      key({ key: "Tab" });
    });
    expect(document.activeElement).toBe(close);
    await act(async () => {
      key({ key: "Escape" });
    });
    expect(container.querySelector(".shortcuts")).toBeNull();
    expect(document.activeElement).toBe(opener());
  });
});

describe("task sheet", () => {
  function Harness(): ReactElement {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" className="opener" onClick={() => setOpen(true)}>
          Open tasks
        </button>
        {open ? (
          <TodoSheet
            tasks={[{ id: 1, text: "ship it", done: false, doing: false }]}
            onToggle={() => undefined}
            onStart={() => undefined}
            onRemove={() => undefined}
            onClear={() => undefined}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </>
    );
  }

  it("focuses inside (not the scrim), wraps Tab and closes on Escape", async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    opener().focus();
    await act(async () => {
      opener().click();
    });
    const sheet = container.querySelector(".sheet__wrap");
    expect(sheet?.getAttribute("aria-modal")).toBe("true");
    expect(sheet?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.classList.contains("sheet__scrim")).toBe(false);

    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".sheet button")];
    const last = buttons[buttons.length - 1];
    last?.focus();
    await act(async () => {
      key({ key: "Tab" });
    });
    // Wrapped to the first control in the sheet, not out to the opener.
    expect(document.activeElement).toBe(buttons[0]);

    await act(async () => {
      key({ key: "Escape" });
    });
    expect(container.querySelector(".sheet__wrap")).toBeNull();
    expect(document.activeElement).toBe(opener());
  });
});

describe("command palette", () => {
  it("opens on Ctrl-K with focus in the query and returns it on Escape", async () => {
    await act(async () => {
      root.render(
        <>
          <button type="button" className="opener">
            Behind the palette
          </button>
          <CommandPalette actions={[{ id: "new", label: "New chat" }]} onRun={() => undefined} />
        </>,
      );
    });
    opener().focus();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    const query = container.querySelector<HTMLInputElement>(".commandpalette__query");
    expect(query).not.toBeNull();
    expect(document.activeElement).toBe(query);
    await act(async () => {
      key({ key: "Tab" });
    });
    expect(document.activeElement).toBe(query);
    await act(async () => {
      key({ key: "Escape" });
    });
    expect(container.querySelector(".commandpalette")).toBeNull();
    expect(document.activeElement).toBe(opener());
  });
});
