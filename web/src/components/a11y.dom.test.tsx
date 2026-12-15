// @vitest-environment jsdom

/**
 * Accessibility-critical behaviour from the round 6 audit, in a real DOM:
 * the slash menu is driven from the composer field (arrows move the
 * highlighted option, announced via aria-activedescendant) without its
 * options becoming extra Tab stops, and repeated list buttons carry
 * distinct accessible names instead of a row of identical "Use".
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { AppearancePage } from "../screens/AppearancePage.js";
import { Composer } from "./Composer.js";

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

const COMMANDS = [
  { name: "review", description: "Look over the current diff" },
  { name: "resume", description: "Pick up where the last turn stopped" },
] as const;

async function typeSlash(): Promise<HTMLTextAreaElement> {
  await act(async () => {
    root.render(
      <Composer disabled={false} placeholder="Message Roan" onSend={() => undefined} commands={COMMANDS} />,
    );
  });
  const field = container.querySelector("textarea");
  if (!(field instanceof HTMLTextAreaElement)) throw new Error("no composer field");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(field, "/re");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field;
}

describe("the slash menu from the keyboard", () => {
  it("announces the highlighted option from the field, options are not Tab stops", async () => {
    const field = await typeSlash();
    expect(field.getAttribute("aria-controls")).toBe("slashmenu-list");
    expect(field.getAttribute("aria-activedescendant")).toBe("slashmenu-option-review");
    const options = [...container.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((option) => option.tabIndex)).toEqual([-1, -1]);
    expect(options.map((option) => option.getAttribute("aria-selected"))).toEqual(["true", "false"]);
  });

  it("ArrowDown moves the announced option", async () => {
    const field = await typeSlash();
    field.focus();
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    expect(field.getAttribute("aria-activedescendant")).toBe("slashmenu-option-resume");
  });

  it("the hidden file picker is not an invisible Tab stop", async () => {
    await typeSlash();
    const picker = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(picker?.tabIndex).toBe(-1);
  });
});

describe("repeated list buttons", () => {
  it("Appearance theme choices have distinct accessible names", async () => {
    const client = { request: () => Promise.resolve({ ok: true }) } as unknown as ChainClient;
    await act(async () => {
      root.render(<AppearancePage client={client} current="mocha" fontSize="normal" accent="pink" />);
    });
    const names = [...container.querySelectorAll("button")].map(
      (button) => button.getAttribute("aria-label") ?? button.textContent.trim(),
    );
    expect(names).toContain("Use Catppuccin Mocha flavour");
    expect(names).toContain("Use Catppuccin Latte flavour");
    expect(names).toContain("Use Catppuccin Pink accent");
    expect(new Set(names).size).toBe(names.length);
  });
});
