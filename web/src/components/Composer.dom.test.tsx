// @vitest-environment jsdom

/**
 * The composer in a real (if small) DOM: the textarea it actually sizes, and
 * the caret that a new conversation puts in it. Both are effects, so the test
 * mounts the component and looks at the element — no source text, no guessed
 * class names.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COMPOSER_CONTROL_SIZE, Composer, mentionPartial } from "./Composer.js";
import type { ChainClient } from "../chain.js";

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

function tree(focusSignal = 0) {
  return (
    <Composer
      disabled={false}
      placeholder="Message Roan"
      onSend={() => undefined}
      focusSignal={focusSignal}
    />
  );
}

function textarea(): HTMLTextAreaElement {
  const element = container.querySelector("textarea");
  if (!(element instanceof HTMLTextAreaElement)) throw new Error("the composer rendered no textarea");
  return element;
}

describe("the composer's field in the DOM", () => {
  it("is never shorter than the control row it shares with the send button", async () => {
    await act(async () => {
      root.render(tree());
    });
    // jsdom has no layout: scrollHeight is 0, which is exactly the first-paint
    // case the floor exists for.
    expect(textarea().style.height).toBe(`${String(COMPOSER_CONTROL_SIZE)}px`);
  });

  it("takes the focus when a new conversation opens, and only then", async () => {
    await act(async () => {
      root.render(tree(0));
    });
    expect(document.activeElement).not.toBe(textarea());

    await act(async () => {
      root.render(tree(1));
    });
    expect(document.activeElement).toBe(textarea());
    expect(textarea().getAttribute("id")).toBe("composer-input");
  });
});

describe("the @file mention menu", () => {
  it("finds the half-typed mention at the end of the draft", () => {
    expect(mentionPartial("read @notes/to")).toBe("notes/to");
    expect(mentionPartial("read @notes/todo.md please")).toBeNull();
    expect(mentionPartial("mail roan@example.com")).toBeNull();
  });

  it("offers workspace files and completes the mention on pick", async () => {
    const client = {
      request: async () => ({ files: [{ path: "notes/todo.md", bytes: 2048 }] }),
    } as unknown as ChainClient;
    await act(async () => {
      root.render(
        <Composer disabled={false} placeholder="Message Roan" onSend={() => undefined} client={client} />,
      );
    });
    const field = textarea();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(field, "read @notes/to");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const option = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("@notes/todo.md"),
    );
    expect(option).toBeDefined();
    await act(async () => {
      option?.click();
    });
    expect(textarea().value).toBe("read @notes/todo.md ");
  });
});
