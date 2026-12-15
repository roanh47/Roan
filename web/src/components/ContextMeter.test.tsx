// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CompactCard, ContextMeter, meterLabel } from "./ContextMeter.js";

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

describe("ContextMeter", () => {
  it("labels measured and estimated readings, with and without a window", () => {
    expect(meterLabel({ usedTokens: 50_000, windowTokens: 200_000, percent: 25, estimated: false })).toBe(
      "50k / 200k · 25%",
    );
    expect(meterLabel({ usedTokens: 1_500, windowTokens: null, percent: null, estimated: true })).toBe(
      "~1.5k tokens",
    );
  });

  it("renders the bar and the Compact button", async () => {
    let compacted = 0;
    await act(async () => {
      root.render(
        <ContextMeter
          meter={{ usedTokens: 180_000, windowTokens: 200_000, percent: 90, estimated: false }}
          onCompact={() => {
            compacted++;
          }}
          compactDisabled={false}
        />,
      );
    });
    expect(container.textContent).toContain("context 180k / 200k · 90%");
    const bar = container.querySelector('[role="meter"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("90");
    const button = [...container.querySelectorAll("button")].find((entry) => entry.textContent === "Compact");
    await act(async () => {
      button?.click();
    });
    expect(compacted).toBe(1);
  });
});

describe("CompactCard", () => {
  it("shows what will be summarised and the estimated tokens before and after", async () => {
    let applied = 0;
    let cancelled = 0;
    await act(async () => {
      root.render(
        <CompactCard
          preview={{
            previewId: "p1",
            summary: "## Goal\nShip the thing.",
            summarised: 12,
            kept: 8,
            tokensBefore: 40_000,
            tokensAfter: 6_000,
          }}
          busy={false}
          onApply={() => {
            applied++;
          }}
          onCancel={() => {
            cancelled++;
          }}
        />,
      );
    });
    expect(container.textContent).toContain("12 messages become the summary");
    expect(container.textContent).toContain("~40k → ~6.0k tokens");
    expect(container.textContent).toContain("Ship the thing.");
    const buttons = [...container.querySelectorAll("button")];
    await act(async () => {
      buttons.find((entry) => entry.textContent === "Cancel")?.click();
    });
    expect(cancelled).toBe(1);
    expect(applied).toBe(0);
  });
});
