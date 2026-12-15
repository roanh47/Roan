// @vitest-environment jsdom

/**
 * Catppuccin appearance: four flavours, fourteen accents, Mocha + pink
 * by default, old settings migrating, and applying a choice writing the
 * palette variables the stylesheet reads.
 */

import { describe, expect, it } from "vitest";

import {
  ACCENTS,
  FONT_SIZES,
  THEMES,
  applyAppearance,
  fontScale,
  isAccentSetting,
  isFontSizeSetting,
  isThemeSetting,
  migrateAccent,
  migrateFlavor,
} from "./appearance.js";
import { CATPPUCCIN, DEFAULT_ACCENT, DEFAULT_FLAVOR } from "./catppuccin.js";

describe("appearance settings", () => {
  it("defaults to Mocha (darkest) with pink", () => {
    expect(DEFAULT_FLAVOR).toBe("mocha");
    expect(DEFAULT_ACCENT).toBe("pink");
    expect(CATPPUCCIN.mocha["base"]).toBe("#1e1e2e");
    expect(CATPPUCCIN.mocha["pink"]).toBe("#f5c2e7");
  });

  it("has all four flavours and all fourteen accents", () => {
    expect(THEMES.map((entry) => entry.value)).toEqual(["latte", "frappe", "macchiato", "mocha"]);
    expect(ACCENTS).toHaveLength(14);
    for (const flavor of THEMES) {
      expect(Object.keys(CATPPUCCIN[flavor.value])).toHaveLength(26);
      for (const accent of ACCENTS) {
        expect(CATPPUCCIN[flavor.value][accent.value]).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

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
    for (const entry of THEMES) expect(isThemeSetting(entry.value)).toBe(true);
    expect(isFontSizeSetting("huge")).toBe(false);
    expect(isAccentSetting("neon")).toBe(false);
    expect(isAccentSetting(null)).toBe(false);
    expect(isThemeSetting("dark")).toBe(false);
    expect(isThemeSetting("system")).toBe(false);
  });

  it("migrates old theme and accent values", () => {
    expect(migrateFlavor("light")).toBe("latte");
    expect(migrateFlavor("dark")).toBe("mocha");
    expect(migrateFlavor("system")).toBe("mocha");
    expect(migrateFlavor("frappe")).toBe("frappe");
    expect(migrateAccent("purple")).toBe("mauve");
    expect(migrateAccent("orange")).toBe("peach");
    expect(migrateAccent("rose")).toBe("pink");
    expect(migrateAccent("green")).toBe("green");
    expect(migrateAccent("neon")).toBe("pink");
  });

  it("applying writes flavour, accent, palette variables and font scale", () => {
    const root = document.createElement("html");
    applyAppearance(root, "large", "mauve", "latte");
    expect(root.style.getPropertyValue("--font-scale")).toBe("1.12");
    expect(root.getAttribute("data-theme")).toBe("latte");
    expect(root.getAttribute("data-accent")).toBe("mauve");
    expect(root.style.getPropertyValue("--bg")).toBe("#eff1f5");
    expect(root.style.getPropertyValue("--accent")).toBe("#8839ef");
    expect(root.style.colorScheme).toBe("light");
    applyAppearance(root, "normal", "pink", "mocha");
    expect(root.style.getPropertyValue("--bg")).toBe("#1e1e2e");
    expect(root.style.getPropertyValue("--accent")).toBe("#f5c2e7");
    expect(root.style.colorScheme).toBe("dark");
  });
});
