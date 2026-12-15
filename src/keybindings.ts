/**
 * Configurable keybindings: which chord does what, as synced settings.
 *
 * A chord is a canonical string — `mod+shift+r`, `mod+,`, `mod+alt+arrowdown`,
 * or the one plain key `?` for shortcuts help. `mod` is Ctrl on Windows/Linux
 * and Cmd on macOS, so one binding travels to every device (rule 9) and means
 * the right key on each. Every other chord must carry `mod`: a plain letter
 * binding would fire while the owner is typing a message, which is exactly
 * what the fixed keys were careful never to do.
 *
 * Settings store only overrides (action → chord, `""` for unbound); the
 * defaults below are the keys Roan shipped with, so an empty override map
 * is today's behaviour. This module is pure and shared: the daemon parses
 * and validates, the app matches key events and draws the settings page.
 */

export const KEY_ACTIONS = [
  "palette",
  "newChat",
  "settings",
  "focusComposer",
  "stopTurn",
  "regenerate",
  "modelPicker",
  "toggleSidebar",
  "findInChat",
  "nextSession",
  "prevSession",
  "shortcuts",
] as const;
export type KeyAction = (typeof KEY_ACTIONS)[number];

export const KEY_ACTION_LABEL: Record<KeyAction, string> = {
  palette: "Open the command palette",
  newChat: "Start a new chat",
  settings: "Open settings",
  focusComposer: "Focus the composer",
  stopTurn: "Stop the running turn",
  regenerate: "Regenerate the last answer",
  modelPicker: "Open the model picker",
  toggleSidebar: "Toggle the sidebar",
  findInChat: "Find in chats",
  nextSession: "Next chat",
  prevSession: "Previous chat",
  shortcuts: "Show keyboard shortcuts",
};

export const DEFAULT_KEYBINDINGS: Record<KeyAction, string> = {
  palette: "mod+k",
  newChat: "mod+n",
  settings: "mod+,",
  focusComposer: "mod+/",
  stopTurn: "mod+.",
  regenerate: "mod+shift+r",
  modelPicker: "mod+shift+m",
  toggleSidebar: "mod+b",
  findInChat: "mod+f",
  nextSession: "mod+alt+arrowdown",
  prevSession: "mod+alt+arrowup",
  shortcuts: "?",
};

/** Overrides as stored: only actions the owner changed; "" means unbound. */
export type KeybindingOverrides = Partial<Record<KeyAction, string>>;

export function isKeyAction(value: unknown): value is KeyAction {
  return typeof value === "string" && (KEY_ACTIONS as readonly string[]).includes(value);
}

const MODIFIERS = ["mod", "alt", "shift"] as const;

/**
 * Canonical form of a chord, or null when it is not a binding Roan will
 * honour: unknown modifiers, no key, a bare key other than `?`, or Escape
 * (which closes overlays and is not up for rebinding).
 */
export function canonicalChord(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const parts = raw.trim().toLowerCase().split("+").filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  const key = parts[parts.length - 1] ?? "";
  const modifiers = parts.slice(0, -1);
  if (key === "escape" || key === "esc") return null;
  if (modifiers.some((modifier) => !(MODIFIERS as readonly string[]).includes(modifier))) return null;
  if (new Set(modifiers).size !== modifiers.length) return null;
  if ((MODIFIERS as readonly string[]).includes(key)) return null;
  if (modifiers.length === 0) return key === "?" ? "?" : null;
  if (!modifiers.includes("mod")) return null;
  const ordered = MODIFIERS.filter((modifier) => modifiers.includes(modifier));
  return [...ordered, key].join("+");
}

/** The chord a key event carries, in the same canonical form. */
export function chordFromEvent(event: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}): string | null {
  const key = event.key.toLowerCase();
  if (key === "control" || key === "meta" || key === "alt" || key === "shift") return null;
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("mod");
  if (event.altKey) parts.push("alt");
  // "?" already implies Shift on most layouts; the stored chord is bare.
  if (event.shiftKey && key !== "?") parts.push("shift");
  parts.push(key);
  return canonicalChord(parts.join("+"));
}

/** Reads stored overrides; anything malformed is dropped, never guessed. */
export function parseKeybindings(raw: unknown): KeybindingOverrides {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: KeybindingOverrides = {};
  for (const [action, chord] of Object.entries(raw as Record<string, unknown>)) {
    if (!isKeyAction(action)) continue;
    if (chord === "") {
      out[action] = "";
      continue;
    }
    const canonical = canonicalChord(chord);
    if (canonical !== null && canonical !== DEFAULT_KEYBINDINGS[action]) out[action] = canonical;
  }
  return out;
}

/** Defaults with overrides applied; "" stays "" (unbound). */
export function resolveKeybindings(
  overrides: KeybindingOverrides,
): Record<KeyAction, string> {
  return { ...DEFAULT_KEYBINDINGS, ...overrides };
}

/**
 * The first pair of actions bound to the same chord, or null. Unbound
 * actions never conflict. The daemon refuses a save that conflicts, so
 * the settings page can name both actions instead of one silently winning.
 */
export function keybindingConflict(
  resolved: Record<KeyAction, string>,
): { chord: string; actions: [KeyAction, KeyAction] } | null {
  const seen = new Map<string, KeyAction>();
  for (const action of KEY_ACTIONS) {
    const chord = resolved[action];
    if (chord.length === 0) continue;
    const other = seen.get(chord);
    if (other !== undefined) return { chord, actions: [other, action] };
    seen.set(chord, action);
  }
  return null;
}

/** Human form for screens: `mod+shift+r` → "Ctrl/Cmd Shift R". */
export function formatChord(chord: string): string {
  if (chord.length === 0) return "Not bound";
  return chord
    .split("+")
    .map((part) => {
      if (part === "mod") return "Ctrl/Cmd";
      if (part === "alt") return "Alt";
      if (part === "shift") return "Shift";
      if (part === "arrowdown") return "↓";
      if (part === "arrowup") return "↑";
      if (part === "arrowleft") return "←";
      if (part === "arrowright") return "→";
      return part.length === 1 ? part.toUpperCase() : part;
    })
    .join(" ");
}
