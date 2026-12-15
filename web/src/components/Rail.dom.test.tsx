// @vitest-environment jsdom

/**
 * Search in the rail, in a real (if small) DOM: typing a query shows
 * hits with snippet and match count, archived chats included, and
 * selecting one hands the app the session and the message to jump to.
 */

import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Rail } from "./Rail.js";
import type { ChainEvent } from "../chain.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

const event = (seq: number, type: string, data: unknown): ChainEvent =>
  ({ v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "n", ts: seq, type, data }) as ChainEvent;

describe("rail search", () => {
  it("shows snippet and match count, archived included, and jumps on select", async () => {
    const selected: [string, number | undefined][] = [];
    const noop = (): void => undefined;
    await act(async () => {
      root.render(
        <Rail
          menuOpen={false}
          disabled={false}
          activeSession="a"
          sessions={[{ id: "a", title: "Storage chat", messages: 2 }]}
          archivedSessions={[{ id: "old", title: "Old incident", messages: 1 }]}
          events={[
            event(1, "message", { text: "the disk filled up", session: "a" }),
            event(2, "assistant", { text: "disk at 98 percent", session: "a" }),
            event(3, "message", { text: "disk error on sda1", session: "old" }),
          ]}
          tasks={[]}
          exportNote={null}
          settingsActive={false}
          searchRef={createRef<HTMLInputElement>()}
          onCloseMenu={noop}
          onNewChat={noop}
          onTemporaryChat={noop}
          onOpenTasks={noop}
          onOpenSettings={noop}
          onSelect={(id, targetSeq) => selected.push([id, targetSeq])}
          onRename={noop}
          onExport={noop}
          onArchive={noop}
          onPin={noop}
          onUnarchive={noop}
          onDelete={noop}
        />,
      );
    });
    const search = container.querySelector<HTMLInputElement>(".rail__search");
    if (search === null) throw new Error("no search box");
    // Ctrl-K opens the command palette, not this box; the placeholder
    // must not claim otherwise.
    expect(search.placeholder).not.toContain("Ctrl-K");

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(search, "disk");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("2 matches");
    expect(container.textContent).toContain("the disk filled up");
    expect(container.textContent).toContain("Old incident");
    expect(container.textContent).toContain("archived");
    expect(container.textContent).toContain("disk error on sda1");

    const hit = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Old incident"),
    );
    await act(async () => {
      hit?.click();
    });
    expect(selected).toEqual([["old", 3]]);
  });
});

describe("rail pinning", () => {
  it("lists pinned chats first and the pin button toggles", async () => {
    const pins: [string, boolean][] = [];
    const noop = (): void => undefined;
    await act(async () => {
      root.render(
        <Rail
          menuOpen={false}
          disabled={false}
          activeSession="a"
          sessions={[
            { id: "a", title: "First chat", messages: 1 },
            { id: "b", title: "Pinned chat", messages: 1, pinned: true },
          ]}
          archivedSessions={[]}
          events={[]}
          tasks={[]}
          exportNote={null}
          settingsActive={false}
          searchRef={createRef<HTMLInputElement>()}
          onCloseMenu={noop}
          onNewChat={noop}
          onTemporaryChat={noop}
          onOpenTasks={noop}
          onOpenSettings={noop}
          onSelect={noop}
          onRename={noop}
          onExport={noop}
          onArchive={noop}
          onPin={(id, pinned) => pins.push([id, pinned])}
          onUnarchive={noop}
          onDelete={noop}
        />,
      );
    });
    const titles = [...container.querySelectorAll(".rail__session")].map((el) => el.textContent ?? "");
    expect(titles[0]).toContain("Pinned chat");
    const pin = container.querySelector<HTMLButtonElement>('[aria-label="Pin First chat"]');
    if (pin === null) throw new Error("no pin button");
    await act(async () => pin.click());
    expect(pins).toEqual([["a", true]]);
  });
});
