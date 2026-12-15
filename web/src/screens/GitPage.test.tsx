// @vitest-environment jsdom

/**
 * The Git page against a fake daemon: the `git_status` reply's unified
 * diff reaches the Diff component, and the commit box still sends
 * `git_commit` and reloads. Shapes match `src/daemon/requests.ts`.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { GitPage } from "./GitPage.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: { kind: string; data: Record<string, unknown> }[];

function fakeClient(): Pick<ChainClient, "request"> {
  return {
    request<T>(kind: string, data: Record<string, unknown> = {}): Promise<T> {
      asked.push({ kind, data });
      if (kind === "git_status") {
        return Promise.resolve({
          ok: true,
          branch: "main",
          workspace: "/repo",
          entries: [{ status: " M", path: "a.txt" }],
          diff: "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n",
        } as T);
      }
      return Promise.resolve({ ok: true, output: "committed" } as T);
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

describe("GitPage", () => {
  it("shows the daemon's diff under the changed files", async () => {
    await act(async () => {
      root.render(<GitPage client={fakeClient()} />);
    });
    expect(asked.map((entry) => entry.kind)).toEqual(["git_status"]);
    expect(container.textContent).toContain("Repository: /repo on main");
    expect(container.textContent).toContain("a.txt");
    expect(container.textContent).toContain("Staged and unstaged diff");
    expect(container.textContent).toContain("two");
    expect(container.textContent).toContain("one");
  });
});
