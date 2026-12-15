// @vitest-environment jsdom

/**
 * The hooks trust screen against a fake daemon: an untrusted synced file
 * shows its commands and a warning, trusting takes two deliberate taps and
 * sends `hooks_trust`, and a trusted file can be untrusted again. The fake
 * answers exactly the shapes `src/daemon/requests.ts` replies with.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { HooksPanel, type HooksStatusReply } from "./HooksPanel.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UNTRUSTED: HooksStatusReply = {
  present: true,
  trusted: false,
  hash: "0123456789abcdef0123",
  hooks: { before_tool: ["echo before"], turn_end: ["notify-send done"] },
};

let container: HTMLDivElement;
let root: Root;
let asked: string[];

function fakeClient(replies: Record<string, HooksStatusReply>): Pick<ChainClient, "request"> {
  return {
    request<T>(kind: string): Promise<T> {
      asked.push(kind);
      const reply = replies[kind];
      if (reply === undefined) return Promise.reject(new Error(`unexpected ${kind}`));
      return Promise.resolve(reply as T);
    },
  };
}

async function mount(client: Pick<ChainClient, "request">): Promise<void> {
  await act(async () => {
    root.render(<HooksPanel client={client} />);
  });
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes(label),
  );
  if (found === undefined) throw new Error(`no button "${label}" in: ${container.textContent ?? ""}`);
  return found;
}

async function click(label: string): Promise<void> {
  await act(async () => {
    button(label).click();
  });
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

describe("HooksPanel", () => {
  it("shows an untrusted file's commands with a warning, and trusts only after confirming", async () => {
    await mount(
      fakeClient({
        hooks_status: UNTRUSTED,
        hooks_trust: { ok: true, ...UNTRUSTED, trusted: true },
      }),
    );
    expect(asked).toEqual(["hooks_status"]);
    expect(container.textContent).toContain("Not trusted on this device");
    expect(container.textContent).toContain("before_tool");
    expect(container.textContent).toContain("echo before");
    expect(container.textContent).toContain("notify-send done");
    expect(container.textContent).toContain("0123456789ab");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "runs the commands above as shell commands on this device",
    );

    // First tap only arms the confirmation; nothing is sent yet.
    await click("Trust these hooks on this device");
    expect(asked).toEqual(["hooks_status"]);
    await click("Yes, trust and run these commands here");
    expect(asked).toEqual(["hooks_status", "hooks_trust"]);
    expect(container.textContent).toContain("Trusted on this device");
  });

  it("cancelling the confirmation sends nothing", async () => {
    await mount(fakeClient({ hooks_status: UNTRUSTED }));
    await click("Trust these hooks on this device");
    await click("Cancel");
    expect(asked).toEqual(["hooks_status"]);
    expect(container.textContent).toContain("Not trusted on this device");
  });

  it("a trusted file can be untrusted, and the screen says hooks stop", async () => {
    await mount(
      fakeClient({
        hooks_status: { ...UNTRUSTED, trusted: true },
        hooks_untrust: { ok: true, ...UNTRUSTED, trusted: false },
      }),
    );
    expect(container.textContent).toContain("Trusted on this device");
    await click("Stop trusting hooks on this device");
    expect(asked).toEqual(["hooks_status", "hooks_untrust"]);
    expect(container.textContent).toContain("Not trusted on this device");
    expect(container.textContent).toContain("Hooks no longer run on this device");
  });

  it("says so when there is no hooks.json, with no trust button", async () => {
    await mount(fakeClient({ hooks_status: { present: false, trusted: false, hash: null, hooks: {} } }));
    expect(container.textContent).toContain("No hooks.json");
    expect(container.textContent).not.toContain("Trust these hooks");
  });

  it("a present but unreadable file gets no trust button", async () => {
    await mount(
      fakeClient({ hooks_status: { present: true, trusted: false, hash: "abc", hooks: {} } }),
    );
    expect(container.textContent).toContain("no commands could be read");
    expect(container.textContent).not.toContain("Trust these hooks");
  });

  it("surfaces a daemon refusal instead of pretending trust stuck", async () => {
    await mount(
      fakeClient({
        hooks_status: UNTRUSTED,
        hooks_trust: { ok: false, error: "there is no hooks.json to trust" },
      }),
    );
    await click("Trust these hooks on this device");
    await click("Yes, trust and run these commands here");
    expect(container.textContent).toContain("there is no hooks.json to trust");
    expect(container.textContent).toContain("Not trusted on this device");
  });
});
