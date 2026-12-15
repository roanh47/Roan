import assert from "node:assert/strict";
import { test } from "node:test";
import { WebSocket } from "ws";

import { EventStore } from "../chain/store.js";
import { createAuditLog } from "../safety/audit-log.js";
import { startPeerServer } from "../transport/server.js";
import { decodeJoinCode } from "./control-protocol.js";
import type { Identity } from "./identity.js";
import { InviteService } from "./invites.js";
import { revokeNode } from "./membership.js";

const CHAIN = "chain-1";
const SELF: Identity = {
  nodeId: "node-a", chainId: CHAIN, token: "secret-a",
  createdAt: "2026-01-01T00:00:00.000Z",
};

interface HelloOutcome {
  readonly ok: boolean;
  readonly code?: number;
  readonly reason?: string;
  readonly socket?: WebSocket;
}

/** Dial the peer port and say hello exactly as a joining daemon would. */
function hello(
  port: number,
  node: string,
  token: string,
  invite?: { id: string; secret: string },
): Promise<HelloOutcome> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${String(port)}/peer`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const timer = setTimeout(() => resolve({ ok: false, reason: "timeout" }), 5_000);
    socket.on("open", () => {
      socket.send(JSON.stringify({
        t: "hello", v: 1, chain: CHAIN, node, haveSeq: 0,
        ...(invite === undefined ? {} : { inviteId: invite.id, inviteSecret: invite.secret }),
      }));
    });
    socket.on("message", () => {
      clearTimeout(timer);
      resolve({ ok: true, socket });
    });
    socket.on("close", (code: number, reason: Buffer) => {
      clearTimeout(timer);
      resolve({ ok: false, code, reason: reason.toString("utf8") });
    });
    socket.on("error", () => undefined);
  });
}

test("invite lifecycle over a real socket: join once, then revoked means out", async () => {
  const store = EventStore.open(":memory:");
  store.append(CHAIN, {
    id: "n-a", node: "node-a", type: "node",
    data: { node: "node-a", name: "Server", host: "127.0.0.1", port: 6769 },
  });
  const audit = createAuditLog({ capacity: 100 });
  const invites = new InviteService({
    session: () => ({ identity: SELF, store }),
    hosts: () => ["127.0.0.1"],
    port: 6769,
    audit,
  });
  const server = await startPeerServer({
    node: "node-a",
    chain: CHAIN,
    token: SELF.token,
    host: "127.0.0.1",
    port: 0,
    authorize: (frame, presented, source) => invites.authorize(frame, presented, source),
  });
  try {
    // No invite, unknown device: refused before any chain data.
    const stranger = await hello(server.port, "node-x", "whatever");
    assert.equal(stranger.ok, false);
    assert.match(stranger.reason ?? "", /not a member/);

    // A revoked invite and an expired invite each say which they are.
    const revokedCode = decodeJoinCode(invites.mint().code);
    invites.revoke(revokedCode.inviteId);
    const revokedAttempt = await hello(server.port, "node-b", "secret-b", {
      id: revokedCode.inviteId, secret: revokedCode.inviteSecret,
    });
    assert.equal(revokedAttempt.ok, false);
    assert.equal(revokedAttempt.code, 4402);
    assert.match(revokedAttempt.reason ?? "", /was revoked/);

    // The real join: invite redeemed, credential registered, hello answered.
    const code = decodeJoinCode(invites.mint().code);
    const joined = await hello(server.port, "node-b", "secret-b", {
      id: code.inviteId, secret: code.inviteSecret,
    });
    assert.equal(joined.ok, true);
    joined.socket?.close();

    // Single use: the same code cannot bring in a second device.
    const reused = await hello(server.port, "node-c", "secret-c", {
      id: code.inviteId, secret: code.inviteSecret,
    });
    assert.equal(reused.ok, false);
    assert.match(reused.reason ?? "", /already used/);

    // The joined device reconnects on its own secret alone.
    const back = await hello(server.port, "node-b", "secret-b");
    assert.equal(back.ok, true);
    back.socket?.close();

    // Revoke it: the old secret and the old node id are both dead.
    store.append(CHAIN, {
      id: "n-b", node: "node-b", type: "node",
      data: { node: "node-b", name: "Phone", host: "127.0.0.1", port: 6769 },
    });
    assert.equal(revokeNode(store, CHAIN, "node-a", "node-b").ok, true);
    const kicked = await hello(server.port, "node-b", "secret-b");
    assert.equal(kicked.ok, false);
    assert.match(kicked.reason ?? "", /was revoked/);

    const reasons = audit.list().map((entry) => entry.reason).join("\n");
    assert.match(reasons, /redeemed by node-b/);
    assert.match(reasons, /refused.*revoked/);
    assert.match(reasons, /refused.*used/);
    assert.match(reasons, /revoked device node-b tried to sync/);
    assert.ok(!reasons.includes(code.inviteSecret));
  } finally {
    await server.close();
    store.close();
  }
});
