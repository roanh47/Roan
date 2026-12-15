// @vitest-environment jsdom

/** The per-provider lenient stream-ending toggle on Models & keys. */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { ProvidersPanel } from "./ProvidersPanel.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: { kind: string; data?: Record<string, unknown> }[];
let mode: "strict" | "lenient";

function fakeClient(): ChainClient {
  return {
    request<T>(kind: string, data?: Record<string, unknown>): Promise<T> {
      asked.push({ kind, ...(data !== undefined ? { data } : {}) });
      if (kind === "provider_save" && data?.["streamTerminator"] === "lenient") mode = "lenient";
      if (kind === "provider_save" && data?.["streamTerminator"] === "strict") mode = "strict";
      return Promise.resolve({
        ok: true,
        presets: [],
        active: "a",
        accounts: [
          {
            id: "a",
            label: "My server",
            baseUrl: "http://127.0.0.1:1234/v1",
            keySet: true,
            preset: null,
            streamTerminator: mode,
          },
        ],
      } as T);
    },
  } as ChainClient;
}

beforeEach(() => {
  asked = [];
  mode = "strict";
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

describe("ProvidersPanel lenient stream ending", () => {
  it("shows the toggle per provider and saves the flip without touching the key", async () => {
    await act(async () => {
      root.render(
        <ProvidersPanel client={fakeClient()} current="test-model" onProviderAdded={() => undefined} />,
      );
    });
    const row = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("My server"),
    );
    await act(async () => {
      row?.click();
    });
    expect(container.textContent).toContain("Lenient stream ending");
    expect(container.textContent).toContain("half-written tool call still fails");

    const toggle = container.querySelector<HTMLInputElement>(
      'input[aria-label="Lenient stream ending for My server"]',
    );
    expect(toggle?.checked).toBe(false);
    await act(async () => {
      toggle?.click();
    });

    const save = asked.find((entry) => entry.kind === "provider_save");
    expect(save?.data?.["streamTerminator"]).toBe("lenient");
    expect(save?.data?.["apiKey"]).toBe("");
    expect(container.textContent).toContain("counts as finished");
    const after = container.querySelector<HTMLInputElement>(
      'input[aria-label="Lenient stream ending for My server"]',
    );
    expect(after?.checked).toBe(true);
  });
});
