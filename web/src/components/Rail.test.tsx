// @vitest-environment jsdom

/**
 * The rail's empty states: no chats yet says where chats will live, and a
 * search that matches nothing says so and offers to clear itself — an
 * empty list with no words reads as a broken app.
 */

import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SessionSummary } from "../chain.js";
import { Rail } from "./Rail.js";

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

async function mount(sessions: SessionSummary[]): Promise<void> {
  const noop = (): void => undefined;
  await act(async () => {
    root.render(
      <Rail
        menuOpen={false}
        disabled={false}
        activeSession={sessions[0]?.id ?? null}
        sessions={sessions}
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
        onPin={noop}
        onUnarchive={noop}
        onDelete={noop}
      />,
    );
  });
}

async function search(text: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>(".rail__search");
  if (input === null) throw new Error("no rail search field");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Rail empty states", () => {
  it("no sessions yet says so", async () => {
    await mount([]);
    expect(container.textContent).toContain("No chats yet");
  });

  it("a search with no match says so and clears", async () => {
    await mount([{ id: "s-1", title: "Groceries", messages: 2 }]);
    expect(container.textContent).toContain("Groceries");
    expect(container.textContent).not.toContain("No chats");

    await search("zzz");
    expect(container.textContent).toContain("No chats match");
    expect(container.textContent).not.toContain("Groceries");

    const clear = [...container.querySelectorAll("button")].find(
      (entry) => entry.textContent === "Clear search",
    );
    await act(async () => {
      clear?.click();
    });
    expect(container.textContent).toContain("Groceries");
  });
});
