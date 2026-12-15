// @vitest-environment jsdom

/**
 * The Editing rules card: the check command and read-only patterns load
 * from the daemon, edit as text, and save back through `editing_rules`;
 * the screen shows what the daemon answered.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { EditingCard, type EditingRules } from "./EditingCard.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let state: EditingRules;
let sent: Record<string, unknown>[];

function fakeClient(): ChainClient {
  const client = {
    request<T>(kind: string, data: Record<string, unknown> = {}): Promise<T> {
      if (kind !== "editing_rules") return Promise.reject(new Error(`unexpected ${kind}`));
      if (Object.keys(data).length > 0) {
        sent.push(data);
        state = {
          postEditCommand: String(data["postEditCommand"] ?? ""),
          readOnlyPaths: (data["readOnlyPaths"] as string[] | undefined) ?? [],
        };
      }
      return Promise.resolve({ ok: true, editing: state } as T);
    },
  };
  return client as unknown as ChainClient;
}

beforeEach(() => {
  state = { postEditCommand: "npm run typecheck", readOnlyPaths: ["generated/**"] };
  sent = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("EditingCard", () => {
  it("loads, edits and saves the command and patterns", async () => {
    await act(async () => {
      root.render(<EditingCard client={fakeClient()} />);
    });
    const command = container.querySelector<HTMLInputElement>('[aria-label="Post-edit check command"]');
    const patterns = container.querySelector<HTMLTextAreaElement>('[aria-label="Read-only paths"]');
    if (command === null || patterns === null) throw new Error("card fields missing");
    expect(command.value).toBe("npm run typecheck");
    expect(patterns.value).toBe("generated/**");
    expect(container.textContent).toMatch(/shell is\s+not bound/);

    await act(async () => {
      setValue(command, "npx prettier --write {file}");
      setValue(patterns, "generated/**\n*.lock\n");
    });
    const save = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Save"));
    if (save === undefined) throw new Error("save button missing");
    await act(async () => {
      save.click();
    });
    expect(sent).toEqual([
      { postEditCommand: "npx prettier --write {file}", readOnlyPaths: ["generated/**", "*.lock"] },
    ]);
    expect(container.textContent).toContain("saved — applies from the next tool call");
  });
});
