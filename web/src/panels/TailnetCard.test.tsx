// @vitest-environment jsdom

/**
 * The Tailscale setup screen against a fake daemon: it checks on
 * open, renders the checklist for the state it was handed, rechecks
 * on demand, switches the per-system steps, and always shows the
 * school-network fallbacks with the no-relay honesty line.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import type { TailnetReply, TailnetStatus } from "../tailnet.js";
import { TailnetCard } from "./TailnetCard.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: string[];
let replies: TailnetReply[];

function report(patch: Partial<TailnetStatus>): TailnetStatus {
  return {
    state: "not-installed",
    platform: "win32",
    checkedAt: "2026-12-15T20:00:00.000Z",
    installed: false,
    loggedIn: null,
    running: false,
    self: null,
    tailnetName: null,
    magicDns: { enabled: null, suffix: null },
    peers: [],
    peersKnown: false,
    peersOnline: 0,
    peersTotal: 0,
    interfaceIpv4: null,
    authUrl: null,
    health: [],
    detail: "Roan could not find Tailscale on this device.",
    roanPeersReachable: null,
    ...patch,
  };
}

function fakeClient(): ChainClient {
  return {
    request<T>(kind: string): Promise<T> {
      asked.push(kind);
      const next = replies.length > 1 ? replies.shift() : replies[0];
      return Promise.resolve(next as T);
    },
  } as ChainClient;
}

beforeEach(() => {
  asked = [];
  replies = [{ ok: true, tailnet: report({}) }];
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

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((entry) => entry.textContent === label);
  if (found === undefined) throw new Error(`no button "${label}"`);
  return found;
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(<TailnetCard client={fakeClient()} />);
  });
}

describe("TailnetCard", () => {
  it("checks on open and walks a fresh Windows laptop through setup", async () => {
    await render();
    expect(asked).toEqual(["tailnet_status"]);
    expect(container.textContent).toContain("Tailscale & school networks");
    expect(container.textContent).toContain("Tailscale is not installed yet");
    expect(container.textContent).toContain("Tailscale installed");
    // The daemon said win32, so the Windows steps open first.
    expect(container.textContent).toContain("system tray");
    const link = container.querySelector('a[href="https://tailscale.com/download/windows"]');
    expect(link).not.toBeNull();
    // Fallbacks and the honest no-relay line are always there.
    expect(container.textContent).toContain("no hosted fallback");
    expect(container.textContent).toContain("Phone hotspot");
    expect(container.textContent).toContain("Wait and sync later");
  });

  it("recheck picks up the connected state with peers and MagicDNS", async () => {
    replies = [
      { ok: true, tailnet: report({ state: "needs-login", installed: true, loggedIn: false, authUrl: "https://login.tailscale.com/a/abc" }) },
      {
        ok: true,
        tailnet: report({
          state: "connected",
          installed: true,
          loggedIn: true,
          running: true,
          self: { name: "laptop", dnsName: "laptop.tail1234.ts.net", ips: ["100.101.102.103"], ipv4: "100.101.102.103" },
          tailnetName: "example.com",
          magicDns: { enabled: true, suffix: "tail1234.ts.net" },
          peers: [
            {
              name: "phone",
              dnsName: "phone.tail1234.ts.net",
              os: "android",
              ips: ["100.101.102.104"],
              ipv4: "100.101.102.104",
              online: true,
              active: true,
              relay: "ams",
              direct: false,
              lastSeen: null,
            },
          ],
          peersKnown: true,
          peersOnline: 1,
          peersTotal: 1,
          roanPeersReachable: 1,
        }),
      },
    ];
    await render();
    expect(container.textContent).toContain("now sign in");
    expect(container.querySelector('a[href="https://login.tailscale.com/a/abc"]')).not.toBeNull();
    await act(async () => {
      button("Check again").click();
    });
    expect(asked).toEqual(["tailnet_status", "tailnet_status"]);
    expect(container.textContent).toContain("Connected — your devices can find each other");
    expect(container.textContent).toContain("laptop.tail1234.ts.net");
    expect(container.textContent).toContain("MagicDNS");
    expect(container.textContent).toContain("via relay ams");
  });

  it("switches the steps per system, Android included", async () => {
    await render();
    await act(async () => {
      button("Android").click();
    });
    expect(container.textContent).toContain("Play Store");
    expect(container.textContent).toContain("one VPN at a time");
    await act(async () => {
      button("Linux").click();
    });
    expect(container.textContent).toContain("sudo tailscale up");
  });

  it("a daemon that does not answer still leaves the guide standing", async () => {
    replies = [{ ok: false, error: "socket closed" }];
    await render();
    expect(container.textContent).toContain("The check failed: socket closed");
    expect(container.textContent).toContain("Set it up");
    expect(container.textContent).toContain("When the network blocks it");
  });
});
