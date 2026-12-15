/**
 * Contrast of the Catppuccin tokens, computed from catppuccin.ts.
 *
 * Every flavour × accent pair must hold WCAG AA (4.5:1) for body text,
 * muted/faint text, accent text, danger/warn text, and both bubble
 * directions. Raw pastel accents cannot carry small text in Latte, so
 * accent-text and the outgoing bubble are same-flavour mixes — this
 * test is what keeps those mixes honest.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  CATPPUCCIN,
  CATPPUCCIN_ACCENTS,
  CATPPUCCIN_FLAVORS,
  catppuccinVars,
} from "./catppuccin.js";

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

describe("Catppuccin token contrast", () => {
  for (const flavor of CATPPUCCIN_FLAVORS) {
    for (const accent of CATPPUCCIN_ACCENTS) {
      it(`${flavor.value}/${accent.value} holds AA`, () => {
        const vars = catppuccinVars(flavor.value, accent.value);
        const get = (name: string): string => {
          const value = vars[name];
          if (value === undefined) throw new Error(`missing ${name}`);
          return value;
        };
        for (const text of ["--fg", "--muted", "--faint", "--accent-text", "--danger", "--warn"]) {
          for (const surface of ["--bg", "--surface", "--banner-bg"]) {
            expect(ratio(get(text), get(surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
          }
        }
        expect(ratio(get("--bubble-out-ink"), get("--bubble-out")), "outgoing bubble").toBeGreaterThanOrEqual(4.5);
        expect(ratio(get("--bubble-in-ink"), get("--bubble-in")), "incoming bubble").toBeGreaterThanOrEqual(4.5);
        expect(ratio(get("--accent-ink"), get("--bubble-out")), "accent ink").toBeGreaterThanOrEqual(4.5);
        expect(ratio(get("--danger-ink"), get("--danger-fill")), "danger fill").toBeGreaterThanOrEqual(4.5);
        // Focus ring is a graphical object: 3:1 against the background.
        expect(ratio(get("--accent-text"), get("--bg")), "focus").toBeGreaterThanOrEqual(3);
      });
    }
  }

  it("chart accents hold 3:1 as graphical objects in dark flavours", () => {
    for (const flavor of CATPPUCCIN_FLAVORS.filter((entry) => entry.dark)) {
      const palette = CATPPUCCIN[flavor.value];
      for (const name of ["blue", "peach", "green", "yellow", "mauve", "teal", "pink", "sky"]) {
        expect(ratio(palette[name] ?? "", palette["base"] ?? ""), `${flavor.value}/${name}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("no non-Catppuccin hex remains in the stylesheet outside the token block", () => {
    const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const body = css.slice(css.indexOf("*,\n*::before"));
    const hardcoded = [...body.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((match) => match[0]);
    expect(hardcoded).toEqual([]);
  });
});
