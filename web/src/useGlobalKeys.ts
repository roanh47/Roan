import { useEffect } from "react";
import {
  chordFromEvent,
  resolveKeybindings,
  type KeyAction,
  type KeybindingOverrides,
} from "../../src/keybindings.js";

export interface GlobalKeyHandlers {
  onNewChat: () => void;
  onOpenSettings: () => void;
  onShortcuts: () => void;
  onFocusComposer?: () => void;
  onStopTurn?: () => void;
  onRegenerate?: () => void;
  onNextSession?: () => void;
  onPrevSession?: () => void;
  onModelPicker?: () => void;
  onToggleSidebar?: () => void;
  onFindInChat?: () => void;
}

const HANDLER_FOR: Record<Exclude<KeyAction, "palette">, keyof GlobalKeyHandlers> = {
  newChat: "onNewChat",
  settings: "onOpenSettings",
  shortcuts: "onShortcuts",
  focusComposer: "onFocusComposer",
  stopTurn: "onStopTurn",
  regenerate: "onRegenerate",
  nextSession: "onNextSession",
  prevSession: "onPrevSession",
  modelPicker: "onModelPicker",
  toggleSidebar: "onToggleSidebar",
  findInChat: "onFindInChat",
};

/**
 * The global keys, from the owner's synced keybindings (defaults are the
 * shipped chords; see src/keybindings.ts). The palette owns its own chord
 * in CommandPalette; everything else lands here.
 *
 * Every binding but `?` carries Ctrl/Cmd, so none of them can fire while
 * the owner is simply typing — a plain letter in the composer is text,
 * never a command, and the chord validator refuses to store one. The
 * modifier bindings do work from inside the composer (stop and
 * regenerate are most wanted mid-thought); `?` alone opens help only
 * outside a text field, where it would otherwise be a question mark.
 */
export function useGlobalKeys(
  handlers: GlobalKeyHandlers,
  overrides: KeybindingOverrides = {},
): void {
  useEffect(() => {
    const bindings = resolveKeybindings(overrides);
    const byChord = new Map<string, KeyAction>();
    for (const [action, chord] of Object.entries(bindings) as [KeyAction, string][]) {
      if (action !== "palette" && chord.length > 0) byChord.set(chord, action);
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const chord = chordFromEvent(event);
      if (chord === null) return;
      const action = byChord.get(chord);
      if (action === undefined) return;
      if (action === "regenerate" && event.repeat) return;
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      // The one plain key: in a text field it is punctuation, not help.
      if (chord === "?" && typing) return;
      const handler = handlers[HANDLER_FOR[action as Exclude<KeyAction, "palette">]];
      if (handler === undefined) return;
      event.preventDefault();
      handler();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
}
