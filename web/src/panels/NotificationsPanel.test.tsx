// @vitest-environment jsdom

/**
 * The Notifications page: master switch, per-kind toggles and quiet hours
 * all round-trip through `platform_settings`, and the screen shows what
 * the daemon answered rather than what was tapped.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { NotificationsPanel, type NotificationPrefs } from "./NotificationsPanel.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: Record<string, unknown>[];
let state: { notifications: boolean; notificationPrefs: NotificationPrefs };

function fakeClient(): ChainClient {
  const client = {
    request<T>(kind: string, data: Record<string, unknown> = {}): Promise<T> {
      if (kind !== "platform_settings") return Promise.reject(new Error(`unexpected ${kind}`));
      asked.push(data);
      if (typeof data["notifications"] === "boolean") {
        state = { ...state, notifications: data["notifications"] };
      }
      const patch = data["notificationPrefs"] as Partial<NotificationPrefs> | undefined;
      if (patch !== undefined) {
        state = { ...state, notificationPrefs: { ...state.notificationPrefs, ...patch } };
      }
      return Promise.resolve({ ok: true, ...state } as T);
    },
  };
  return client as unknown as ChainClient;
}

beforeEach(() => {
  asked = [];
  state = {
    notifications: true,
    notificationPrefs: {
      turnDone: true,
      jobDone: true,
      question: true,
      approval: true,
      quietStart: null,
      quietEnd: null,
    },
  };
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

async function mount(): Promise<void> {
  await act(async () => {
    root.render(<NotificationsPanel client={fakeClient()} />);
  });
}

async function click(label: string): Promise<void> {
  const button = [...container.querySelectorAll("button")].find(
    (entry) =>
      entry.getAttribute("aria-label") === label || entry.textContent === label,
  );
  if (button === undefined) throw new Error(`no button "${label}" in: ${container.textContent ?? ""}`);
  await act(async () => {
    button.click();
  });
}

describe("NotificationsPanel", () => {
  it("shows the master switch and every kind", async () => {
    await mount();
    expect(container.textContent).toContain("Turn notifications off");
    for (const label of ["Turn finished", "Background job ended", "Roan has a question", "Approval needed"]) {
      expect(container.textContent).toContain(label);
    }
    expect(container.textContent).toContain("No quiet hours");
  });

  it("a kind toggle saves just that kind", async () => {
    await mount();
    await click("Turn finished notifications");
    expect(asked).toContainEqual({ notificationPrefs: { turnDone: false } });
    const toggle = container.querySelector('[aria-label="Turn finished notifications"]');
    expect(toggle?.textContent).toBe("Off");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
  });

  it("setting a quiet start fills a default end; clearing removes both", async () => {
    await mount();
    const start = container.querySelector<HTMLInputElement>('[aria-label="Quiet hours start"]');
    if (start === null) throw new Error("no quiet start field");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(start, "22:30");
      start.dispatchEvent(new Event("input", { bubbles: true }));
      start.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(asked).toContainEqual({
      notificationPrefs: { quietStart: "22:30", quietEnd: "07:00" },
    });
    expect(container.textContent).toContain("Quiet from 22:30 to 07:00");

    await click("Clear quiet hours");
    expect(asked).toContainEqual({
      notificationPrefs: { quietStart: null, quietEnd: null },
    });
    expect(container.textContent).toContain("No quiet hours");
  });
});
