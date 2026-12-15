import { describe, expect, it } from "vitest";

import { HISTORY_IDLE, historyStep } from "./prompt-history.js";

const HISTORY = ["first prompt", "second prompt", "third prompt"];

describe("prompt history browsing", () => {
  it("walks older with ArrowUp and back to the draft with ArrowDown", () => {
    let step = historyStep(HISTORY, HISTORY_IDLE, "half-written", -1);
    expect(step?.value).toBe("third prompt");
    step = historyStep(HISTORY, step?.nav ?? HISTORY_IDLE, step?.value ?? "", -1);
    expect(step?.value).toBe("second prompt");
    step = historyStep(HISTORY, step?.nav ?? HISTORY_IDLE, step?.value ?? "", -1);
    expect(step?.value).toBe("first prompt");
    // The oldest entry stays put instead of wrapping.
    step = historyStep(HISTORY, step?.nav ?? HISTORY_IDLE, step?.value ?? "", -1);
    expect(step?.value).toBe("first prompt");
    step = historyStep(HISTORY, step?.nav ?? HISTORY_IDLE, step?.value ?? "", 1);
    expect(step?.value).toBe("second prompt");
    step = historyStep(HISTORY, step?.nav ?? HISTORY_IDLE, step?.value ?? "", 1);
    expect(step?.value).toBe("third prompt");
    // Past the newest, the interrupted draft comes back whole.
    step = historyStep(HISTORY, step?.nav ?? HISTORY_IDLE, step?.value ?? "", 1);
    expect(step?.value).toBe("half-written");
    expect(step?.nav).toEqual(HISTORY_IDLE);
  });

  it("leaves ArrowDown alone when not browsing, and empty history alone", () => {
    expect(historyStep(HISTORY, HISTORY_IDLE, "draft", 1)).toBeNull();
    expect(historyStep([], HISTORY_IDLE, "", -1)).toBeNull();
  });
});
