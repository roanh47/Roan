// @vitest-environment jsdom

/**
 * S38: the logs screen and the address it reads. The URL is derived from
 * the control socket, never the page origin — in the native shell the
 * origin is tauri.localhost, which serves nothing.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { daemonHttpUrlFor } from "../host.js";
import { LogsPanel, filterLog } from "./LogsPanel.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let fetched: string[];

beforeEach(() => {
  fetched = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

function stubFetch(body: string, ok = true, status = 200): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      fetched.push(url);
      return Promise.resolve({
        ok,
        status,
        text: () => Promise.resolve(body),
      });
    }),
  );
}

async function mount(): Promise<void> {
  await act(async () => {
    root.render(<LogsPanel url="http://127.0.0.1:6769/log" />);
  });
}

describe("daemonHttpUrlFor", () => {
  it("puts /log beside /ws on the daemon, whatever the page origin is", () => {
    expect(daemonHttpUrlFor("ws://127.0.0.1:6769/ws", "/log")).toBe("http://127.0.0.1:6769/log");
    expect(daemonHttpUrlFor("wss://pc.tailnet:6769/ws", "/log")).toBe("https://pc.tailnet:6769/log");
    expect(daemonHttpUrlFor("ws://100.101.2.3:6769/ws?x=1", "log")).toBe(
      "http://100.101.2.3:6769/log",
    );
  });
});

describe("LogsPanel", () => {
  it("fetches the log, filters by word and by problems only", async () => {
    stubFetch("boot ok\npeer connected\nerror: dial failed\nturn done\n");
    await mount();
    expect(fetched).toEqual(["http://127.0.0.1:6769/log"]);
    expect(container.textContent).toContain("boot ok");
    expect(container.textContent).toContain("error: dial failed");

    const field = container.querySelector<HTMLInputElement>('input[aria-label="Filter the log"]');
    if (field === null) throw new Error("no filter field");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(field, "peer");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("peer connected");
    expect(container.textContent).not.toContain("boot ok");

    await act(async () => {
      setter?.call(field, "");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const problems = [...container.querySelectorAll("button")].find(
      (entry) => entry.textContent === "Problems only",
    );
    await act(async () => {
      problems?.click();
    });
    expect(container.textContent).toContain("error: dial failed");
    expect(container.textContent).not.toContain("turn done");
  });

  it("an HTTP error is reported, not shown as log text", async () => {
    stubFetch("<html>not found</html>", false, 404);
    await mount();
    expect(container.textContent).toContain("cannot read the log");
    expect(container.textContent).toContain("404");
    expect(container.textContent).not.toContain("not found</html>");
  });

  it("filterLog drops blanks and matches case-insensitively", () => {
    expect(filterLog("Alpha\n\nbeta\n", "ALPHA", false)).toEqual(["Alpha"]);
    expect(filterLog("ok\nFailed to dial\n", "", true)).toEqual(["Failed to dial"]);
  });
});
