// @vitest-environment jsdom

/**
 * The doctor card: run, read pass/fail rows, copy the raw diagnostics.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { DoctorCard } from "./DoctorCard.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let copied: string[];

beforeEach(() => {
  copied = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (text: string): Promise<void> => {
        copied.push(text);
        return Promise.resolve();
      },
    },
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe("DoctorCard", () => {
  it("runs, shows checks, and copies the daemon's text", async () => {
    const client = {
      request<T>(kind: string): Promise<T> {
        if (kind !== "doctor") return Promise.reject(new Error(`unexpected ${kind}`));
        return Promise.resolve({
          ok: true,
          text: "appVersion: 0.1.9\nchainCheck: PROBLEMS",
          health: { version: "0.1.9", chain: "chain-1", head: 3, peers: 0, dataPath: "~/.Roan" },
          diagnostics: { providerId: "groq", model: "llama" },
          chainCheck: { ok: false, count: 3, head: 3, problems: ["gap at seq 2"] },
        } as T);
      },
    } as unknown as ChainClient;
    await act(async () => {
      root.render(<DoctorCard client={client} />);
    });
    const run = [...container.querySelectorAll("button")].find(
      (entry) => entry.textContent === "Run diagnostics",
    );
    await act(async () => {
      run?.click();
    });
    expect(container.querySelector(".doctor__check--fail")?.textContent).toContain("gap at seq 2");
    expect(container.querySelector(".doctor__check--warn")?.textContent).toContain("none connected");
    expect(container.textContent).toContain("Raw diagnostics");

    const copy = [...container.querySelectorAll("button")].find(
      (entry) => entry.textContent === "Copy diagnostics",
    );
    await act(async () => {
      copy?.click();
    });
    expect(copied).toEqual(["appVersion: 0.1.9\nchainCheck: PROBLEMS"]);
    expect(container.textContent).toContain("Diagnostics copied");
  });
});
