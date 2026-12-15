/**
 * How the app looks: Catppuccin flavour, Catppuccin accent, text size.
 *
 * All three are synced settings (rule 9) — the daemon owns the values and
 * sends them in the state frame. Applying them writes the flavour/accent
 * attributes plus the semantic CSS variables from catppuccin.ts, and
 * `--font-scale` multiplies every font-size in styles.css.
 */

import {
  CATPPUCCIN_ACCENTS,
  CATPPUCCIN_FLAVORS,
  catppuccinVars,
  isCatppuccinAccent,
  isCatppuccinFlavor,
  migrateAccent,
  migrateFlavor,
} from "./catppuccin.js";
import type { CatppuccinAccent, CatppuccinFlavor } from "./catppuccin.js";

export type ThemeSetting = CatppuccinFlavor;
export type AccentSetting = CatppuccinAccent;
export type FontSizeSetting = "small" | "normal" | "large" | "xlarge";

export const THEMES = CATPPUCCIN_FLAVORS;
export const ACCENTS = CATPPUCCIN_ACCENTS;

export const FONT_SIZES: readonly {
  value: FontSizeSetting;
  label: string;
  hint: string;
  scale: number;
}[] = [
  { value: "small", label: "Small", hint: "more on screen", scale: 0.9 },
  { value: "normal", label: "Normal", hint: "the size the app shipped with", scale: 1 },
  { value: "large", label: "Large", hint: "easier to read", scale: 1.12 },
  { value: "xlarge", label: "Extra large", hint: "the biggest text", scale: 1.25 },
];

export function isThemeSetting(value: unknown): value is ThemeSetting {
  return isCatppuccinFlavor(value);
}

export function isFontSizeSetting(value: unknown): value is FontSizeSetting {
  return value === "small" || value === "normal" || value === "large" || value === "xlarge";
}

export function isAccentSetting(value: unknown): value is AccentSetting {
  return isCatppuccinAccent(value);
}

export { migrateAccent, migrateFlavor };

/** The `--font-scale` multiplier for one setting; unknown values read as normal. */
export function fontScale(fontSize: FontSizeSetting): number {
  return FONT_SIZES.find((entry) => entry.value === fontSize)?.scale ?? 1;
}

/** Write flavour, accent and text size onto the root element the CSS reads. */
export function applyAppearance(
  root: HTMLElement,
  fontSize: FontSizeSetting,
  accent: AccentSetting,
  flavor: ThemeSetting = "mocha",
): void {
  root.style.setProperty("--font-scale", String(fontScale(fontSize)));
  root.setAttribute("data-theme", flavor);
  root.setAttribute("data-accent", accent);
  root.style.colorScheme = flavor === "latte" ? "light" : "dark";
  for (const [name, value] of Object.entries(catppuccinVars(flavor, accent))) {
    root.style.setProperty(name, value);
  }
}
