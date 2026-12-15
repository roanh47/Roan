// @vitest-environment jsdom

/**
 * The Sync screen: devices with last seen and a revoke that asks first,
 * invites with expiry and revocation, and the revoked list.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient, ChainSnapshot } from "../chain.js";
import { DevicesPage } from "./DevicesPage.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let requests: { kind: string; data: Record<string, unknown> }[];

function snapshot(over: Partial<ChainSnapshot>): ChainSnapshot {
  const base: ChainSnapshot = {
    status: "open",
    chain: "chain-1",
    node: "node-a",
    peer: null,
    events: [],
    pending: [],
    lastSeq: 10,
    error: null,
    connectionIssue: null,
    theme: "system",
    fontSize: "normal",
    accent: "green",
    permissionMode: "open",
    keybindings: {},
    setupGuideDismissed: false,
    invite: null,
    inviteExpiresAt: null,
    invites: [],
    revokedNodes: [],
    selfRevoked: false,
    sessions: [],
    archivedSessions: [],
    activeSession: null,
    peers: [],
    nodes: [
      { node: "node-a", name: "Server", host: "100.64.0.1", port: 6769, live: true },
      {
        node: "node-b", name: "Phone", host: "100.64.0.9", port: 6769,
        live: false, lastSeen: 1_700_000_000_000,
      },
    ],
    ask: null,
    jobsFinished: null,
    notify: null,
    queued: null,
    stream: null,
  };
  return { ...base, ...over };
}

function client(): ChainClient {
  return {
    request: async (kind: string, data: Record<string, unknown> = {}) => {
      requests.push({ kind, data });
      return { ok: true };
    },
    renameNode: () => undefined,
    grantDevice: async () => undefined,
    syncTest: async () => undefined,
    leaveChain: () => undefined,
  } as unknown as ChainClient;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  requests = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent?.trim() === text,
  );
  if (found === undefined) throw new Error(`no button ${text}`);
  return found;
}

describe("DevicesPage", () => {
  it("shows devices with last seen and revokes only after confirming", async () => {
    await act(async () => root.render(<DevicesPage snapshot={snapshot({})} client={client()} />));
    expect(container.textContent).toContain("Phone");
    expect(container.textContent).toContain("last seen");
    await act(async () => button("Revoke").click());
    expect(container.textContent).toContain("cannot rejoin as");
    expect(requests).toEqual([]);
    await act(async () => button("Revoke device").click());
    expect(requests).toEqual([{ kind: "node_revoke", data: { node: "node-b" } }]);
  });

  it("creates an invite when none is outstanding", async () => {
    await act(async () => root.render(<DevicesPage snapshot={snapshot({})} client={client()} />));
    await act(async () => button("Create an invite").click());
    expect(requests).toEqual([{ kind: "invite_create", data: {} }]);
  });

  it("shows the outstanding invite with QR, expiry and revoke", async () => {
    const expiresAt = Date.now() + 10 * 60_000;
    await act(async () =>
      root.render(
        <DevicesPage
          snapshot={snapshot({
            invite: "invite-code-text",
            inviteExpiresAt: expiresAt,
            invites: [
              {
                id: "inv-1", expiresAt, status: "pending",
                createdBy: "node-a", redeemedBy: null,
              },
            ],
          })}
          client={client()}
        />,
      ),
    );
    await act(async () => button("Invite a device").click());
    expect(container.querySelector("svg.qr")).not.toBeNull();
    expect(container.textContent).toContain("Works once");
    expect(container.textContent).toContain("invite-code-text");
    await act(async () => button("Revoke this invite").click());
    expect(requests).toEqual([{ kind: "invite_revoke", data: { id: "inv-1" } }]);
  });

  it("lists revoked devices and warns when this device is one", async () => {
    await act(async () =>
      root.render(
        <DevicesPage
          snapshot={snapshot({
            revokedNodes: [{ node: "node-c", name: "Old laptop" }],
            selfRevoked: true,
          })}
          client={client()}
        />,
      ),
    );
    expect(container.textContent).toContain("Revoked devices");
    expect(container.textContent).toContain("Old laptop");
    expect(container.textContent).toContain("This device was revoked");
  });
});
