// @vitest-environment jsdom

/**
 * The global keys: every binding carries Ctrl/Cmd except `?`, so typing in
 * the composer can never trigger one; the modifier bindings work from
 * inside a text field, where stop/regenerate are wanted.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useGlobalKeys, type GlobalKeyHandlers } from "./useGlobalKeys.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let fired: string[];

function Harness({ overrides = {} }: { overrides?: Record<string, string> } = {}): null {
  const record =
    (name: string): (() => void) =>
    () => {
      fired.push(name);
    };
  const handlers: GlobalKeyHandlers = {
    onNewChat: record("new"),
    onOpenSettings: record("settings"),
    onShortcuts: record("shortcuts"),
    onFocusComposer: record("composer"),
    onStopTurn: record("stop"),
    onRegenerate: record("regenerate"),
    onNextSession: record("next"),
    onPrevSession: record("prev"),
    onModelPicker: record("model"),
    onToggleSidebar: record("sidebar"),
    onFindInChat: record("find"),
  };
  useGlobalKeys(handlers, overrides);
  return null;
}

beforeEach(async () => {
  fired = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<Harness />);
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

function key(init: KeyboardEventInit, target: EventTarget = window): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
  );
}

describe("useGlobalKeys", () => {
  it("binds the documented keys", () => {
    key({ key: "n", ctrlKey: true });
    key({ key: ",", metaKey: true });
    key({ key: "/", ctrlKey: true });
    key({ key: ".", ctrlKey: true });
    key({ key: "R", ctrlKey: true, shiftKey: true });
    key({ key: "M", metaKey: true, shiftKey: true });
    key({ key: "b", ctrlKey: true });
    key({ key: "f", ctrlKey: true });
    key({ key: "ArrowDown", ctrlKey: true, altKey: true });
    key({ key: "ArrowUp", ctrlKey: true, altKey: true });
    key({ key: "?" });
    expect(fired).toEqual([
      "new", "settings", "composer", "stop", "regenerate", "model",
      "sidebar", "find", "next", "prev", "shortcuts",
    ]);
  });

  it("plain typing triggers nothing, and ? in a field is a question mark", () => {
    const input = document.createElement("textarea");
    document.body.append(input);
    for (const plain of ["n", "b", "f", "m", "r", "/", ".", "?"]) {
      key({ key: plain }, input);
    }
    key({ key: "ArrowDown" }, input);
    expect(fired).toEqual([]);
    input.remove();
  });

  it("modifier bindings work from inside the composer", () => {
    const input = document.createElement("textarea");
    document.body.append(input);
    key({ key: ".", ctrlKey: true }, input);
    key({ key: "R", ctrlKey: true, shiftKey: true }, input);
    expect(fired).toEqual(["stop", "regenerate"]);
    input.remove();
  });

  it("honours a rebound chord and an unbound action", async () => {
    await act(async () => {
      root.render(<Harness overrides={{ newChat: "mod+j", toggleSidebar: "" }} />);
    });
    key({ key: "n", ctrlKey: true });
    key({ key: "j", ctrlKey: true });
    key({ key: "b", ctrlKey: true });
    expect(fired).toEqual(["new"]);
  });

  it("regenerate does not repeat while the key is held", () => {
    key({ key: "R", ctrlKey: true, shiftKey: true, repeat: true });
    expect(fired).toEqual([]);
  });
});
