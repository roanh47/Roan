/**
 * Contrast of the design tokens, computed from the shipped stylesheet.
 *
 * Round 6 audit finding: `--faint` sat at 2.9–3.8:1 in both themes while
 * carrying real text (hints, timestamps, placeholders) in 60+ places, and
 * three surfaces hardcoded a near-black background, so light-theme text
 * (dark ink) landed on them unreadably. The tokens now hold WCAG AA
 * (4.5:1) for every text colour on every surface it can sit on, in both
 * themes and every accent family; this test keeps them there.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { CHART_COLORS } from "./components/Chart.js";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** Custom properties declared by one exact selector block. */
function tokens(selector: string): Map<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = new RegExp(`${escaped}\\s*\\{([^{}]*)\\}`).exec(css);
  if (block === null) throw new Error(`no block for ${selector}`);
  const found = new Map<string, string>();
  for (const match of (block[1] ?? "").matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-f]{6})/gi)) {
    found.set(match[1] ?? "", (match[2] ?? "").toLowerCase());
  }
  return found;
}

function luminance(hex: string): number {
  const channel = (at: number): number => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function ratio(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

const TEXT = ["--fg", "--muted", "--faint", "--accent", "--danger", "--warn"] as const;
const SURFACES = ["--bg", "--surface", "--surface-2", "--banner-bg", "--sunken"] as const;
const ACCENTS = ["blue", "purple", "orange", "rose"] as const;

function theme(name: "dark" | "light", accent?: string): Map<string, string> {
  const merged = tokens(":root");
  if (name === "light") for (const [key, value] of tokens(':root[data-theme="light"]')) merged.set(key, value);
  if (accent !== undefined) {
    const selector =
      name === "light" ? `:root[data-theme="light"][data-accent="${accent}"]` : `:root[data-accent="${accent}"]`;
    for (const [key, value] of tokens(selector)) merged.set(key, value);
  }
  return merged;
}

describe("token contrast", () => {
  for (const name of ["dark", "light"] as const) {
    for (const accent of [undefined, ...ACCENTS]) {
      it(`${name}${accent === undefined ? "" : `/${accent}`} text holds AA on every surface`, () => {
        const vars = theme(name, accent);
        for (const text of TEXT) {
          for (const surface of SURFACES) {
            const fg = vars.get(text);
            const bg = vars.get(surface);
            if (fg === undefined || bg === undefined) throw new Error(`missing ${text} or ${surface}`);
            expect(ratio(fg, bg), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
          }
        }
        const ink = vars.get("--accent-ink");
        const fill = vars.get("--accent");
        if (ink === undefined || fill === undefined) throw new Error("missing accent pair");
        expect(ratio(ink, fill), "accent-ink on accent").toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("chart colours hold 3:1 on both theme backgrounds", () => {
    const dark = theme("dark").get("--bg") ?? "";
    const light = theme("light").get("--surface") ?? "";
    for (const color of CHART_COLORS) {
      expect(ratio(color, dark), `${color} on dark`).toBeGreaterThanOrEqual(3);
      expect(ratio(color, light), `${color} on light`).toBeGreaterThanOrEqual(3);
    }
  });

  it("no surface hardcodes a theme colour outside the token blocks", () => {
    // Appearance swatches are the one honest exception: they preview the
    // accent families themselves.
    const body = css
      .slice(css.indexOf("*,\n*::before"))
      .replace(/\.appearance__swatch[^{}]*\{[^{}]*\}/g, "");
    const hardcoded = [...body.matchAll(/background(?:-color)?:\s*#[0-9a-f]{3,8}/gi)].map(
      (match) => match[0],
    );
    expect(hardcoded).toEqual([]);
  });
});
