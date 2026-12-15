// @vitest-environment jsdom

/**
 * Text size and accent: closed sets, one scale per size, and applying a
 * choice writes exactly what the stylesheet reads (`--font-scale` and
 * `data-accent` on the root).
 */

import { describe, expect, it } from "vitest";

import {
  ACCENTS,
  FONT_SIZES,
  applyAppearance,
  fontScale,
  isAccentSetting,
  isFontSizeSetting,
} from "./appearance.js";

describe("appearance settings", () => {
  it("every size has a distinct scale, normal is 1", () => {
    const scales = FONT_SIZES.map((entry) => entry.scale);
    expect(new Set(scales).size).toBe(scales.length);
    expect(fontScale("normal")).toBe(1);
    expect(fontScale("small")).toBeLessThan(1);
    expect(fontScale("xlarge")).toBeGreaterThan(fontScale("large"));
  });

  it("the guards accept only the closed sets", () => {
    for (const entry of FONT_SIZES) expect(isFontSizeSetting(entry.value)).toBe(true);
    for (const entry of ACCENTS) expect(isAccentSetting(entry.value)).toBe(true);
    expect(isFontSizeSetting("huge")).toBe(false);
    expect(isFontSizeSetting(16)).toBe(false);
    expect(isAccentSetting("neon")).toBe(false);
    expect(isAccentSetting(null)).toBe(false);
  });

  it("applying writes the CSS variable and the accent attribute", () => {
    const root = document.createElement("html");
    applyAppearance(root, "large", "purple");
    expect(root.style.getPropertyValue("--font-scale")).toBe("1.12");
    expect(root.getAttribute("data-accent")).toBe("purple");
    applyAppearance(root, "normal", "green");
    expect(root.style.getPropertyValue("--font-scale")).toBe("1");
    expect(root.getAttribute("data-accent")).toBe("green");
  });
});
