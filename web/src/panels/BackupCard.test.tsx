// @vitest-environment jsdom

/** The backup card: synced schedule, status, and back-up-now over frames. */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { BackupCard } from "./BackupCard.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: { kind: string; data?: Record<string, unknown> }[];
let state: { enabled: boolean; schedule: string; keep: number; count: number };

function fakeClient(): ChainClient {
  return {
    request<T>(kind: string, data?: Record<string, unknown>): Promise<T> {
      asked.push({ kind, ...(data !== undefined ? { data } : {}) });
      if (kind === "backup_settings" && data !== undefined) {
        state = { ...state, ...data } as typeof state;
      }
      if (kind === "backup_now") {
        state = { ...state, count: state.count + 1 };
        return Promise.resolve({
          ok: true,
          path: "/home/.Roan/backups/backup-now",
          status: {
            ok: true,
            ...state,
            dir: "/home/.Roan/backups",
            latest: { path: "/home/.Roan/backups/backup-now", createdAt: "2026-12-15T12:00:00.000Z", count: 3, head: 3, sessions: 1 },
          },
        } as T);
      }
      return Promise.resolve({
        ok: true,
        ...state,
        dir: "/home/.Roan/backups",
        latest:
          state.count === 0
            ? null
            : { path: "/home/.Roan/backups/backup-old", createdAt: "2026-12-15T03:30:00.000Z", count: 3, head: 3, sessions: 1 },
      } as T);
    },
  } as ChainClient;
}

beforeEach(() => {
  asked = [];
  state = { enabled: true, schedule: "daily 03:30", keep: 7, count: 1 };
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

describe("BackupCard", () => {
  it("shows the schedule and latest bundle, changes both, and backs up now", async () => {
    await act(async () => {
      root.render(<BackupCard client={fakeClient()} />);
    });
    expect(container.textContent).toContain("keeping the newest 7");
    expect(container.textContent).toContain("verified against its manifest");
    expect(container.textContent).toContain("treat the backups folder as a secret");

    const select = container.querySelector<HTMLSelectElement>("#backup-schedule");
    await act(async () => {
      if (select !== null) {
        select.value = "weekly sun 03:30";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    expect(asked).toContainEqual({ kind: "backup_settings", data: { schedule: "weekly sun 03:30" } });

    const now = [...container.querySelectorAll("button")].find((b) => b.textContent === "Back up now");
    await act(async () => {
      now?.click();
    });
    expect(asked).toContainEqual({ kind: "backup_now" });
    expect(container.textContent).toContain("Backup written and verified");

    const off = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Turn scheduled backups off"),
    );
    await act(async () => {
      off?.click();
    });
    expect(asked).toContainEqual({ kind: "backup_settings", data: { enabled: false } });
    expect(container.textContent).toContain("off everywhere");
  });
});
