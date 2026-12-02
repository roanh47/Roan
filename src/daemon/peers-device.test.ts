/**
 * Device control over a real peer socket, end to end in one process.
 *
 * The server-side peers instance sends one device_req; the peer is a real
 * PeerClient acting as the phone (with device control enabled and a grant in
 * its own chain). The phone runs the allowlisted command and writes a
 * device_result event into its chain — that event is the answer.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryStore } from "../sync/memory-store.js";
import { PeerClient } from "../transport/client.js";
import { peerLinks, peerPort, sendDeviceRequest, startPeers, stopPeers } from "./peers.js";

const CHAIN = "chain-device-request";
const TOKEN = "token-for-the-test";
const QUIET = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const WIRE_QUIET = { log: () => {} };

/** The phone side: its own chain, where the phone allows itself to be asked. */
function phoneStore() {
  const store = createMemoryStore({ chain: CHAIN, nodeId: "node-phone" });
  store.append({
    v: 1,
    chain: CHAIN,
    seq: 1,
    id: "grant-1",
    node: "node-phone",
    ts: Date.now(),
    type: "device_grant",
    data: { node: "node-phone", enabled: true },
  });
  return store;
}

test("a device request reaches the peer, which runs it and writes the answer", async () => {
  const store = createMemoryStore({ chain: CHAIN, nodeId: "node-server" });
  await startPeers({ store, token: TOKEN, logger: QUIET, port: 0 });
  const phone = phoneStore();
  const client = new PeerClient({
    url: `ws://127.0.0.1:${String(peerPort())}/peer`,
    token: TOKEN,
    chain: CHAIN,
    node: "node-phone",
    logger: WIRE_QUIET,
    device: { store: phone },
  });
  try {
    for (let attempt = 0; attempt < 100 && !client.connected; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(client.connected, true, "the phone link should be up");
    // The server side registers the inbound link a moment after the client
    // handshake; wait for its own view before asking it to send.
    for (let attempt = 0; attempt < 100 && !peerLinks().some((link) => link.node === "node-phone"); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(peerLinks().some((link) => link.node === "node-phone"), "the server should see the phone link");

    const sent = sendDeviceRequest("node-phone", "uptime", CHAIN);
    assert.equal(sent.sent, true, `the request should be sent: ${sent.reason ?? ""}`);

    const deadline = Date.now() + 8_000;
    let result: { accepted?: unknown; node?: unknown; command?: unknown; output?: unknown } | null = null;
    while (Date.now() < deadline && result === null) {
      const found = phone.all().find((event) => event.type === "device_result");
      if (found !== undefined) result = found.data as typeof result;
      else await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(result !== null, "the phone should write a device_result event");
    assert.equal(result["node"], "node-phone");
    assert.equal(result["command"], "uptime");
    assert.equal(result["accepted"], true);
    assert.equal(typeof result["output"], "string");
  } finally {
    await client.close();
    await stopPeers();
  }
});

test("without peering running there is nothing to send on", () => {
  const sent = sendDeviceRequest("node-phone", "uptime", CHAIN);
  assert.equal(sent.sent, false);
  assert.match(sent.reason ?? "", /peering/i);
});
