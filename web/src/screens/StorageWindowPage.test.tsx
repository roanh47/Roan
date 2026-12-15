// @vitest-environment jsdom

/**
 * S52: the storage window screen — the button sends `storage_window` and
 * the answer, open or refused, is what the screen says.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { StorageWindowPage } from "./StorageWindowPage.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: string[];

beforeEach(() => {
  asked = [];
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

async function mount(reply: Record<string, unknown> | Error): Promise<void> {
  const client = {
    request<T>(kind: string): Promise<T> {
      asked.push(kind);
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply as T);
    },
  } as unknown as ChainClient;
  await act(async () => {
    root.render(<StorageWindowPage client={client} />);
  });
}

async function open(): Promise<void> {
  const button = [...container.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes("Open the storage window"),
  );
  if (button === undefined) throw new Error("no open button");
  await act(async () => {
    button.click();
  });
}

describe("StorageWindowPage", () => {
  it("opens the window and names what appeared", async () => {
    await mount({ ok: true, created: ["downloads", "pictures"], existed: ["shared"], refused: null });
    await open();
    expect(asked).toEqual(["storage_window"]);
    expect(container.textContent).toContain("Windows open: downloads, pictures, shared");
  });

  it("shows the refusal reason when the grant is missing", async () => {
    await mount({
      ok: false,
      created: [],
      existed: [],
      refused: "no access to the shared storage — grant All files access",
    });
    await open();
    expect(container.textContent).toContain("grant All files access");
    expect(container.textContent).not.toContain("Windows open");
  });

  it("a silent daemon is reported, not spun on forever", async () => {
    await mount(new Error("socket closed"));
    await open();
    expect(container.textContent).toContain("the daemon did not answer");
  });
});
