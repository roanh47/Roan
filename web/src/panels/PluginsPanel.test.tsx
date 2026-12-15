// @vitest-environment jsdom

/**
 * The plugins screen against a fake daemon: loaded and failed plugins both
 * show, with source and the loader's error, so a broken home plugin is
 * visible instead of silently missing its tools.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { PluginsPanel, type PluginReportReply } from "./PluginsPanel.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: string[];

function fakeClient(plugins: PluginReportReply[]): Pick<ChainClient, "request"> {
  return {
    request<T>(kind: string): Promise<T> {
      asked.push(kind);
      return Promise.resolve({ plugins } as T);
    },
  };
}

beforeEach(() => {
  asked = [];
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

describe("PluginsPanel", () => {
  it("lists loaded and failed plugins with source and error", async () => {
    await act(async () => {
      root.render(
        <PluginsPanel
          client={fakeClient([
            { id: "web", kind: "web", source: "bundled", ok: true, capabilities: ["tools", "web-providers"] },
            { id: "mine", kind: "general", source: "home", ok: false, error: "boom: no register" },
          ])}
        />,
      );
    });
    expect(asked).toEqual(["plugins_list"]);
    expect(container.textContent).toContain("web");
    expect(container.textContent).toContain("built in");
    expect(container.textContent).toContain("loaded");
    expect(container.textContent).toContain("may register: tools, web-providers");
    expect(container.textContent).toContain("declares no capabilities");
    expect(container.textContent).toContain("mine");
    expect(container.textContent).toContain("from your home folder");
    expect(container.textContent).toContain("failed to load");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("boom: no register");
    // The in-process warning is part of the screen, not fine print elsewhere.
    expect(container.textContent).toContain("run inside Roan on this device");
  });

  it("says so when nothing loaded", async () => {
    await act(async () => {
      root.render(<PluginsPanel client={fakeClient([])} />);
    });
    expect(container.textContent).toContain("No plugins loaded on this device.");
  });

  it("refresh asks again", async () => {
    await act(async () => {
      root.render(<PluginsPanel client={fakeClient([])} />);
    });
    const refresh = [...container.querySelectorAll("button")].find((entry) =>
      entry.textContent?.includes("Refresh"),
    );
    if (refresh === undefined) throw new Error("no Refresh button");
    await act(async () => {
      refresh.click();
    });
    expect(asked).toEqual(["plugins_list", "plugins_list"]);
  });
});
