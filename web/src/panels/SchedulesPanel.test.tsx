// @vitest-environment jsdom

/**
 * S46: the schedules screen. Jobs the daemon holds carry a `schedule`
 * (`daily 07:30`); the panel used to read only the legacy `every`, so those
 * rows showed no rhythm, and a refused save still redrew the list as if it
 * had stuck.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { SchedulesPanel, scheduleFromInput } from "./SchedulesPanel.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface CronJob {
  id: string;
  title: string;
  prompt: string;
  schedule?: string;
  every?: string;
  enabled?: boolean;
}

let container: HTMLDivElement;
let root: Root;
let asked: { kind: string; data: Record<string, unknown> }[];
let held: CronJob[];
let refuseSave: string | null;

beforeEach(() => {
  asked = [];
  refuseSave = null;
  held = [
    { id: "morning", title: "Morning", prompt: "summarise yesterday", schedule: "daily 07:30", enabled: true },
    { id: "legacy", title: "Legacy", prompt: "old rhythm", every: "30m", enabled: false },
  ];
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

function fakeClient(): ChainClient {
  const client = {
    request<T>(kind: string, data: Record<string, unknown> = {}): Promise<T> {
      asked.push({ kind, data });
      if (kind === "cron_list") return Promise.resolve({ jobs: held } as T);
      if (kind === "cron_save") {
        if (refuseSave !== null) return Promise.resolve({ ok: false, error: refuseSave } as T);
        // Like the daemon: an `in …` job is stored as the absolute moment.
        held = (data["jobs"] as CronJob[]).map((job) =>
          job.schedule?.startsWith("in ") === true
            ? { ...job, schedule: "once 2026-12-20 09:30" }
            : job,
        );
        return Promise.resolve({ ok: true, jobs: held } as T);
      }
      return Promise.reject(new Error(`unexpected ${kind}`));
    },
  };
  return client as unknown as ChainClient;
}

async function mount(): Promise<void> {
  await act(async () => {
    root.render(<SchedulesPanel client={fakeClient()} />);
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

async function type(placeholder: string, text: string): Promise<void> {
  const field = container.querySelector<HTMLInputElement>(
    `input[placeholder="${placeholder}"]`,
  );
  if (field === null) throw new Error(`no input "${placeholder}"`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("SchedulesPanel", () => {
  it("shows the daemon's schedule and the legacy interval alike", async () => {
    await mount();
    expect(container.textContent).toContain("daily 07:30 · summarise yesterday");
    expect(container.textContent).toContain("30m · old rhythm");
    expect(container.textContent).toContain("On");
    expect(container.textContent).toContain("Off");
  });

  it("adds a job in schedule language and toggles and deletes through cron_save", async () => {
    await mount();
    await type("Title", "Evening");
    await type("What should he do? (e.g. summarise my inbox)", "plan tomorrow");
    await type("every 30m · daily 07:30 · weekdays 07:30 · weekly mon 07:30 · once 2026-12-20 07:30 · in 2h", "daily 21:00");
    await click("Add schedule");
    const saved = held.find((job) => job.title === "Evening");
    expect(saved?.schedule).toBe("daily 21:00");
    expect(saved?.every).toBeUndefined();
    expect(container.textContent).toContain("saved");

    await click("On");
    expect(held.find((job) => job.id === "morning")?.enabled).toBe(false);
    // The schedule survives the toggle round trip untouched.
    expect(held.find((job) => job.id === "morning")?.schedule).toBe("daily 07:30");

    const deletes = [...container.querySelectorAll("button")].filter(
      (entry) => entry.textContent === "Delete",
    );
    await act(async () => {
      deletes[0]?.click();
    });
    expect(held.some((job) => job.id === "morning")).toBe(false);
  });

  it("a refused save keeps showing the list the daemon holds", async () => {
    await mount();
    refuseSave = 'job "x" has a schedule nobody can read: "whenever"';
    await type("Title", "Whenever");
    await type("What should he do? (e.g. summarise my inbox)", "do it whenever");
    await type("every 30m · daily 07:30 · weekdays 07:30 · weekly mon 07:30 · once 2026-12-20 07:30 · in 2h", "whenever");
    await click("Add schedule");
    expect(container.textContent).toContain("has a schedule nobody can read");
    expect(container.textContent).not.toContain("Whenever ·");
    expect(held.some((job) => job.title === "Whenever")).toBe(false);
  });

  it("bare intervals become schedules the daemon can read", () => {
    expect(scheduleFromInput("30m")).toBe("every 30m");
    expect(scheduleFromInput("2h")).toBe("every 2h");
    expect(scheduleFromInput("1d")).toBe("every 24h");
    expect(scheduleFromInput("daily 07:30")).toBe("daily 07:30");
    expect(scheduleFromInput(" every 45m ")).toBe("every 45m");
  });
});

describe("SchedulesPanel one-shots", () => {
  it("explains the forms and shows the anchored moment the daemon stored", async () => {
    await mount();
    expect(container.textContent).toContain("switches itself off");
    await type("Title", "Tea");
    await type("What should he do? (e.g. summarise my inbox)", "tea is ready");
    await type(
      "every 30m · daily 07:30 · weekdays 07:30 · weekly mon 07:30 · once 2026-12-20 07:30 · in 2h",
      "in 2h",
    );
    await click("Add schedule");
    expect(held.find((job) => job.title === "Tea")?.schedule).toBe("once 2026-12-20 09:30");
    expect(container.textContent).toContain("once 2026-12-20 09:30 · tea is ready");
  });
});
