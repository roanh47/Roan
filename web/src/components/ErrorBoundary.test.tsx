// @vitest-environment jsdom

/**
 * A render crash shows a recovery screen instead of a blank app: reload,
 * try again, and copyable diagnostics that never carry the query string
 * (a pairing code rides there).
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ErrorBoundary, crashDiagnostics } from "./ErrorBoundary.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let copied: string[];
let reloads: number;

function Boom({ fail }: { fail: boolean }): null {
  if (fail) throw new Error("the transcript fold exploded");
  return null;
}

beforeEach(() => {
  copied = [];
  reloads = 0;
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
  // React logs the caught error; the test asserts on the screen, not stderr.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

async function mount(fail: boolean): Promise<void> {
  await act(async () => {
    root.render(
      <ErrorBoundary
        onReload={() => {
          reloads += 1;
        }}
      >
        <Boom fail={fail} />
        <p>the app</p>
      </ErrorBoundary>,
    );
  });
}

async function click(label: string): Promise<void> {
  const button = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === label,
  );
  if (button === undefined) throw new Error(`no button "${label}" in: ${container.textContent ?? ""}`);
  await act(async () => {
    button.click();
  });
}

describe("ErrorBoundary", () => {
  it("renders children while nothing throws", async () => {
    await mount(false);
    expect(container.textContent).toContain("the app");
  });

  it("a crash shows the recovery screen, not a blank page", async () => {
    await mount(true);
    expect(container.textContent).toContain("Roan hit a snag");
    expect(container.textContent).toContain("the transcript fold exploded");
    expect(container.textContent).toContain("Your conversations are safe");

    await click("Reload Roan");
    expect(reloads).toBe(1);
  });

  it("copy diagnostics carries the error and never the query string", async () => {
    window.history.replaceState(null, "", "/?pair=SECRETCODE");
    await mount(true);
    await click("Copy diagnostics");
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("the transcript fold exploded");
    expect(copied[0]).not.toContain("SECRETCODE");
    expect(container.textContent).toContain("Diagnostics copied");
    window.history.replaceState(null, "", "/");
  });

  it("try again re-renders the children", async () => {
    await mount(true);
    expect(container.textContent).toContain("Roan hit a snag");
    await mount(false);
    await click("Try again");
    expect(container.textContent).toContain("the app");
    expect(container.textContent).not.toContain("Roan hit a snag");
  });

  it("diagnostics clip long stacks", () => {
    const error = new Error("x");
    error.stack = "y".repeat(5000);
    const text = crashDiagnostics(error, null, new Date("2026-12-15T00:00:00Z"));
    expect(text).toContain("at: 2026-12-15T00:00:00.000Z");
    expect(text.length).toBeLessThan(2600);
  });
});
