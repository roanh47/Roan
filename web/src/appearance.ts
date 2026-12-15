/**
 * How the app looks beyond dark/light: text size and accent colour.
 *
 * Both are synced settings (rule 9) — the daemon owns the values and sends
 * them in the state frame, like the theme. Applying them is two root
 * attributes/variables the stylesheet already keys off: `data-accent`
 * picks the accent token set, and `--font-scale` multiplies every
 * font-size in styles.css (each is `calc(Npx * var(--font-scale))`).
 */

export type FontSizeSetting = "small" | "normal" | "large" | "xlarge";
export type AccentSetting = "green" | "blue" | "purple" | "orange" | "rose";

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

export const ACCENTS: readonly { value: AccentSetting; label: string }[] = [
  { value: "green", label: "Green" },
  { value: "blue", label: "Blue" },
  { value: "purple", label: "Purple" },
  { value: "orange", label: "Orange" },
  { value: "rose", label: "Rose" },
];

export function isFontSizeSetting(value: unknown): value is FontSizeSetting {
  return value === "small" || value === "normal" || value === "large" || value === "xlarge";
}

export function isAccentSetting(value: unknown): value is AccentSetting {
  return (
    value === "green" ||
    value === "blue" ||
    value === "purple" ||
    value === "orange" ||
    value === "rose"
  );
}

/** The `--font-scale` multiplier for one setting; unknown values read as normal. */
export function fontScale(fontSize: FontSizeSetting): number {
  return FONT_SIZES.find((entry) => entry.value === fontSize)?.scale ?? 1;
}

/** Write the two appearance values onto the root element the CSS reads. */
export function applyAppearance(
  root: HTMLElement,
  fontSize: FontSizeSetting,
  accent: AccentSetting,
): void {
  root.style.setProperty("--font-scale", String(fontScale(fontSize)));
  root.setAttribute("data-accent", accent);
}
