/**
 * Catppuccin is the only colour system in Roan.
 *
 * Official palette values for all four flavours and all fourteen accents.
 * Semantic UI tokens are either an official token or a mix of two official
 * tokens from the same flavour; the mixes exist where a raw pastel accent
 * cannot carry small text at WCAG AA (notably Latte). No other hue enters.
 */

export type CatppuccinFlavor = "latte" | "frappe" | "macchiato" | "mocha";
export type CatppuccinAccent =
  | "rosewater" | "flamingo" | "pink" | "mauve" | "red" | "maroon"
  | "peach" | "yellow" | "green" | "teal" | "sky" | "sapphire"
  | "blue" | "lavender";

export const CATPPUCCIN_FLAVORS: readonly {
  value: CatppuccinFlavor; label: string; hint: string; dark: boolean;
}[] = [
  { value: "latte", label: "Latte", hint: "the light flavour", dark: false },
  { value: "frappe", label: "Frappé", hint: "soft dark", dark: true },
  { value: "macchiato", label: "Macchiato", hint: "mid dark", dark: true },
  { value: "mocha", label: "Mocha", hint: "the darkest flavour", dark: true },
];

export const CATPPUCCIN_ACCENTS: readonly { value: CatppuccinAccent; label: string }[] = [
  { value: "rosewater", label: "Rosewater" },
  { value: "flamingo", label: "Flamingo" },
  { value: "pink", label: "Pink" },
  { value: "mauve", label: "Mauve" },
  { value: "red", label: "Red" },
  { value: "maroon", label: "Maroon" },
  { value: "peach", label: "Peach" },
  { value: "yellow", label: "Yellow" },
  { value: "green", label: "Green" },
  { value: "teal", label: "Teal" },
  { value: "sky", label: "Sky" },
  { value: "sapphire", label: "Sapphire" },
  { value: "blue", label: "Blue" },
  { value: "lavender", label: "Lavender" },
];

export const DEFAULT_FLAVOR: CatppuccinFlavor = "mocha";
export const DEFAULT_ACCENT: CatppuccinAccent = "pink";

export type CatppuccinPalette = Readonly<Record<string, string>>;

export const CATPPUCCIN: Readonly<Record<CatppuccinFlavor, CatppuccinPalette>> = {
  latte: Object.freeze({
    rosewater: "#dc8a78", flamingo: "#dd7878", pink: "#ea76cb", mauve: "#8839ef",
    red: "#d20f39", maroon: "#e64553", peach: "#fe640b", yellow: "#df8e1d",
    green: "#40a02b", teal: "#179299", sky: "#04a5e5", sapphire: "#209fb5",
    blue: "#1e66f5", lavender: "#7287fd", text: "#4c4f69", subtext1: "#5c5f77",
    subtext0: "#6c6f85", overlay2: "#7c7f93", overlay1: "#8c8fa1", overlay0: "#9ca0b0",
    surface2: "#acb0be", surface1: "#bcc0cc", surface0: "#ccd0da", base: "#eff1f5",
    mantle: "#e6e9ef", crust: "#dce0e8",
  }),
  frappe: Object.freeze({
    rosewater: "#f2d5cf", flamingo: "#eebebe", pink: "#f4b8e4", mauve: "#ca9ee6",
    red: "#e78284", maroon: "#ea999c", peach: "#ef9f76", yellow: "#e5c890",
    green: "#a6d189", teal: "#81c8be", sky: "#99d1db", sapphire: "#85c1dc",
    blue: "#8caaee", lavender: "#babbf1", text: "#c6d0f5", subtext1: "#b5bfe2",
    subtext0: "#a5adce", overlay2: "#949cbb", overlay1: "#838ba7", overlay0: "#737994",
    surface2: "#626880", surface1: "#51576d", surface0: "#414559", base: "#303446",
    mantle: "#292c3c", crust: "#232634",
  }),
  macchiato: Object.freeze({
    rosewater: "#f4dbd6", flamingo: "#f0c6c6", pink: "#f5bde6", mauve: "#c6a0f6",
    red: "#ed8796", maroon: "#ee99a0", peach: "#f5a97f", yellow: "#eed49f",
    green: "#a6da95", teal: "#8bd5ca", sky: "#91d7e3", sapphire: "#7dc4e4",
    blue: "#8aadf4", lavender: "#b7bdf8", text: "#cad3f5", subtext1: "#b8c0e0",
    subtext0: "#a5adcb", overlay2: "#939ab7", overlay1: "#8087a2", overlay0: "#6e738d",
    surface2: "#5b6078", surface1: "#494d64", surface0: "#363a4f", base: "#24273a",
    mantle: "#1e2030", crust: "#181926",
  }),
  mocha: Object.freeze({
    rosewater: "#f5e0dc", flamingo: "#f2cdcd", pink: "#f5c2e7", mauve: "#cba6f7",
    red: "#f38ba8", maroon: "#eba0ac", peach: "#fab387", yellow: "#f9e2af",
    green: "#a6e3a1", teal: "#94e2d5", sky: "#89dceb", sapphire: "#74c7ec",
    blue: "#89b4fa", lavender: "#b4befe", text: "#cdd6f4", subtext1: "#bac2de",
    subtext0: "#a6adc8", overlay2: "#9399b2", overlay1: "#7f849c", overlay0: "#6c7086",
    surface2: "#585b70", surface1: "#45475a", surface0: "#313244", base: "#1e1e2e",
    mantle: "#181825", crust: "#11111b",
  }),
};

export function isCatppuccinFlavor(value: unknown): value is CatppuccinFlavor {
  return value === "latte" || value === "frappe" || value === "macchiato" || value === "mocha";
}

export function isCatppuccinAccent(value: unknown): value is CatppuccinAccent {
  return CATPPUCCIN_ACCENTS.some((entry) => entry.value === value);
}

/** Old dark/light/system settings migrate into the nearest Catppuccin flavour. */
export function migrateFlavor(value: unknown): CatppuccinFlavor {
  if (isCatppuccinFlavor(value)) return value;
  if (value === "light") return "latte";
  return DEFAULT_FLAVOR;
}

/** Old five-accent settings migrate into their nearest Catppuccin accent. */
export function migrateAccent(value: unknown): CatppuccinAccent {
  if (isCatppuccinAccent(value)) return value;
  if (value === "purple") return "mauve";
  if (value === "orange") return "peach";
  if (value === "rose") return "pink";
  return DEFAULT_ACCENT;
}

function channels(hex: string): readonly [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

/** Mix two official tokens; `weight` is the share of the first colour. */
export function mixCatppuccin(first: string, second: string, weight: number): string {
  const a = channels(first);
  const b = channels(second);
  const mixed = a.map((value, index) =>
    Math.round(value * weight + (b[index] ?? 0) * (1 - weight)),
  );
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The semantic CSS variables for one flavour/accent pair. Raw official
 * tokens are exposed as `--ctp-*`; the app's older token names remain as
 * aliases so every screen follows the same palette without a rename sweep.
 */
export function catppuccinVars(
  flavor: CatppuccinFlavor,
  accent: CatppuccinAccent,
): Readonly<Record<string, string>> {
  const p = CATPPUCCIN[flavor];
  const get = (name: string): string => p[name] ?? p["text"] ?? "#cdd6f4";
  const accentHex = get(accent);
  const light = flavor === "latte";
  const accentText = mixCatppuccin(accentHex, get("text"), light ? 0.3 : 0.65);
  const bubbleOut = mixCatppuccin(accentHex, get("text"), light ? 0.3 : 0.82);
  const ink = light ? get("base") : get("crust");
  const vars: Record<string, string> = {};
  for (const [name, value] of Object.entries(p)) vars[`--ctp-${name}`] = value;
  Object.assign(vars, {
    "--bg": get("base"),
    "--surface": get("mantle"),
    "--surface-2": get("surface0"),
    "--sunken": get("crust"),
    "--line": get("surface2"),
    "--line-soft": get("surface1"),
    "--fg": get("text"),
    "--text": get("text"),
    "--muted": get("subtext1"),
    "--faint": mixCatppuccin(get("subtext0"), get("text"), 0.55),
    "--accent": accentHex,
    "--accent-text": accentText,
    "--accent-ink": ink,
    "--accent-dim": mixCatppuccin(accentHex, get("surface0"), 0.38),
    "--bubble-out": bubbleOut,
    "--bubble-out-ink": ink,
    "--bubble-in": get("surface0"),
    "--bubble-in-ink": get("text"),
    "--danger": mixCatppuccin(get("red"), get("text"), light ? 0.3 : 0.65),
    "--danger-fill": get("red"),
    "--danger-ink": ink,
    "--warn": mixCatppuccin(get("yellow"), get("text"), light ? 0.3 : 0.65),
    "--banner-bg": get("mantle"),
    "--shadow": get("crust"),
  });
  return Object.freeze(vars);
}
