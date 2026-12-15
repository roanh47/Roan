// @vitest-environment jsdom

/**
 * A31: the bar exists exactly while this conversation holds a live
 * computer-use grant on this device, says so in the chat, and its Stop
 * sends computer_stop. No grant, no driver, no bar — never a claim about
 * another device.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { ControllingBar } from "./ControllingBar.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  if (root !== null) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

async function render(answer: Record<string, unknown>): Promise<{ kinds: string[]; text: string }> {
  const kinds: string[] = [];
  const client = {
    request: (kind: string) => {
      kinds.push(kind);
      return Promise.resolve(
        kind === "computer_stop" ? { ...answer, allowed: false, expiresAt: null } : answer,
      );
    },
  } as unknown as ChainClient;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<ControllingBar client={client} session="chat-1" />);
  });
  return { kinds, text: container.textContent ?? "" };
}

describe("the controlling-device bar", () => {
  it("shows while a grant is live, with minutes left and a Stop that revokes", async () => {
    const { kinds, text } = await render({
      ok: true,
      available: true,
      allowed: true,
      expiresAt: Date.now() + 9 * 60_000,
    });
    expect(text).toContain("Roan is controlling this device");
    expect(text).toContain("9 minutes left");
    const stop = [...(container?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Stop",
    );
    expect(stop).toBeDefined();
    await act(async () => {
      stop?.click();
    });
    expect(kinds).toContain("computer_stop");
    expect(container?.textContent ?? "").not.toContain("controlling this device");
  });

  it("renders nothing without a grant", async () => {
    const { text } = await render({ ok: true, available: true, allowed: false, expiresAt: null });
    expect(text).toBe("");
  });

  it("renders nothing on a device that cannot be controlled, grant or not", async () => {
    const { text } = await render({
      ok: true,
      available: false,
      allowed: true,
      expiresAt: Date.now() + 60_000,
    });
    expect(text).toBe("");
  });
});
