// @vitest-environment jsdom

/**
 * S45: the background jobs screen against the daemon's frame shapes —
 * list, output, stop, empty and refused.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { JobsPanel } from "./JobsPanel.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface JobRow {
  id: number;
  command: string;
  status: string;
  exitCode: number | null;
  output: string;
}

let container: HTMLDivElement;
let root: Root;
let asked: { kind: string; data: Record<string, unknown> }[];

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

function fakeClient(jobs: JobRow[] | { error: string }): ChainClient {
  const client = {
    request<T>(kind: string, data: Record<string, unknown> = {}): Promise<T> {
      asked.push({ kind, data });
      if (!Array.isArray(jobs)) return Promise.resolve({ ok: false, error: jobs.error } as T);
      if (kind === "job_stop") {
        const stopped = jobs.map((job) =>
          job.id === data["id"] ? { ...job, status: "stopped" } : job,
        );
        return Promise.resolve({ ok: true, jobs: stopped } as T);
      }
      return Promise.resolve({ ok: true, jobs } as T);
    },
  };
  return client as unknown as ChainClient;
}

async function mount(client: ChainClient): Promise<void> {
  await act(async () => {
    root.render(<JobsPanel client={client} />);
  });
}

async function click(label: string): Promise<void> {
  const button = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === label,
  );
  if (button === undefined) throw new Error(`no button "${label}" in: ${container.textContent ?? ""}`);
  await act(async () => {
    button.click();
  });
}

describe("JobsPanel", () => {
  it("lists jobs, shows output on demand, and stops a running one", async () => {
    await mount(
      fakeClient([
        { id: 1, command: "sleep 60", status: "running", exitCode: null, output: "warming up" },
        { id: 2, command: "make build", status: "exited", exitCode: 0, output: "done" },
      ]),
    );
    expect(asked[0]).toEqual({ kind: "jobs_list", data: {} });
    expect(container.textContent).toContain("sleep 60");
    expect(container.textContent).toContain("Running");
    expect(container.textContent).toContain("Finished · exit 0");
    expect(container.textContent).not.toContain("warming up");

    const showButtons = [...container.querySelectorAll("button")].filter(
      (entry) => entry.textContent === "Show output",
    );
    await act(async () => {
      showButtons[0]?.click();
    });
    expect(container.textContent).toContain("warming up");

    await click("Stop");
    expect(asked).toContainEqual({ kind: "job_stop", data: { id: 1 } });
    expect(container.textContent).toContain("Stopped");
  });

  it("says when nothing runs, and when the daemon refuses", async () => {
    await mount(fakeClient([]));
    expect(container.textContent).toContain("Nothing is running in the background.");

    await mount(fakeClient({ error: "jobs unavailable" }));
    expect(container.textContent).toContain("jobs unavailable");
  });
});
