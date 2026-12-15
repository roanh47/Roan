// @vitest-environment jsdom

/** The webhook card: status is a boolean, the secret is sent once and cleared. */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { WebhookCard } from "./WebhookCard.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: { kind: string; data?: Record<string, unknown> }[];
let configured: boolean;

function fakeClient(): ChainClient {
  return {
    request<T>(kind: string, data?: Record<string, unknown>): Promise<T> {
      asked.push({ kind, ...(data !== undefined ? { data } : {}) });
      if (kind === "webhook_inbound_secret_set") configured = true;
      if (kind === "webhook_inbound_secret_remove") configured = false;
      return Promise.resolve({ ok: true, configured } as T);
    },
  } as ChainClient;
}

beforeEach(() => {
  asked = [];
  configured = false;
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

describe("WebhookCard", () => {
  it("shows off, sends the secret once, clears it, and can turn off", async () => {
    await act(async () => {
      root.render(<WebhookCard client={fakeClient()} />);
    });
    expect(container.textContent).toContain("Status: off");

    const input = container.querySelector<HTMLInputElement>("#webhook-secret");
    expect(input).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "a-long-enough-secret");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const turnOn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Turn on");
    await act(async () => {
      turnOn?.click();
    });
    expect(asked).toContainEqual({ kind: "webhook_inbound_secret_set", data: { secret: "a-long-enough-secret" } });
    expect(container.textContent).toContain("Status: on");
    expect(container.querySelector<HTMLInputElement>("#webhook-secret")?.value).toBe("");
    expect(container.textContent).not.toContain("a-long-enough-secret");

    const turnOff = [...container.querySelectorAll("button")].find((b) => b.textContent === "Turn off");
    await act(async () => {
      turnOff?.click();
    });
    expect(container.textContent).toContain("Status: off");
  });
});
