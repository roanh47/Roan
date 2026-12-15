import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canonicalChord,
  chordFromEvent,
  DEFAULT_KEYBINDINGS,
  formatChord,
  keybindingConflict,
  parseKeybindings,
  resolveKeybindings,
} from "./keybindings.js";

describe("keybindings", () => {
  it("defaults are the shipped keys and do not conflict", () => {
    assert.equal(DEFAULT_KEYBINDINGS.newChat, "mod+n");
    assert.equal(DEFAULT_KEYBINDINGS.shortcuts, "?");
    assert.equal(keybindingConflict(resolveKeybindings({})), null);
  });

  it("canonicalises modifier order and refuses unsafe chords", () => {
    assert.equal(canonicalChord("shift+mod+R"), "mod+shift+r");
    assert.equal(canonicalChord("mod+alt+ArrowDown"), "mod+alt+arrowdown");
    assert.equal(canonicalChord("n"), null, "a plain letter would fire while typing");
    assert.equal(canonicalChord("alt+n"), null, "mod is required");
    assert.equal(canonicalChord("mod+escape"), null);
    assert.equal(canonicalChord("mod+mod+n"), null);
    assert.equal(canonicalChord("hyper+n"), null);
    assert.equal(canonicalChord("?"), "?");
  });

  it("reads a key event as a chord, ctrl and cmd both meaning mod", () => {
    const base = { altKey: false, shiftKey: false };
    assert.equal(chordFromEvent({ key: "n", ctrlKey: true, metaKey: false, ...base }), "mod+n");
    assert.equal(chordFromEvent({ key: "N", ctrlKey: false, metaKey: true, ...base }), "mod+n");
    assert.equal(
      chordFromEvent({ key: "?", ctrlKey: false, metaKey: false, altKey: false, shiftKey: true }),
      "?",
    );
    assert.equal(chordFromEvent({ key: "Shift", ctrlKey: false, metaKey: false, altKey: false, shiftKey: true }), null);
    assert.equal(chordFromEvent({ key: "n", ctrlKey: false, metaKey: false, ...base }), null);
  });

  it("parses overrides, dropping malformed and default-equal entries", () => {
    assert.deepEqual(
      parseKeybindings({ newChat: "mod+j", settings: "", bogus: "mod+x", stopTurn: "plain", palette: "mod+k" }),
      { newChat: "mod+j", settings: "" },
    );
    assert.deepEqual(parseKeybindings("nope"), {});
  });

  it("names a conflict instead of letting one binding win silently", () => {
    const resolved = resolveKeybindings({ newChat: "mod+k" });
    const conflict = keybindingConflict(resolved);
    assert.equal(conflict?.chord, "mod+k");
    assert.deepEqual(conflict?.actions, ["palette", "newChat"]);
    assert.equal(keybindingConflict(resolveKeybindings({ palette: "", newChat: "mod+k" })), null);
  });

  it("formats chords for screens", () => {
    assert.equal(formatChord("mod+shift+r"), "Ctrl/Cmd Shift R");
    assert.equal(formatChord("mod+alt+arrowdown"), "Ctrl/Cmd Alt ↓");
    assert.equal(formatChord(""), "Not bound");
  });
});
