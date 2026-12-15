/**
 * Revocation cuts outbound links too, including one that never connected.
 *
 * The classmate simulation found the hole: revoking a phone that was away
 * left the laptop's outbound client redialling it, and when the lost phone
 * came back the laptop pushed it the whole chain — post-revocation events
 * included — even though the phone's own hello was refused. A disconnected
 * link has no handshake name, so it must be cut by the node it was seeded
 * for; and a link that connects to a revoked node must close before it
 * seeds. The second half is walked end to end by
 * tests/integration/classmate.test.ts; this pins the first.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryStore } from "../sync/memory-store.js";
import { addPeer, dropPeer, peerLinks, startPeers, stopPeers } from "./peers.js";

const QUIET = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

test("dropPeer cuts a seeded outbound link that never connected", async () => {
  const store = createMemoryStore({ chain: "chain-revoke", nodeId: "node-laptop" });
  await startPeers({ store, token: "token-for-the-test", logger: QUIET, port: 0 });
  try {
    // Roster seeding knows whose address this is; nothing listens there,
    // so the link never handshakes and has no peer name to match on.
    addPeer({ host: "127.0.0.3", port: 9, node: "node-phone" });
    assert.equal(peerLinks().length, 1, "the seeded link exists");
    assert.equal(dropPeer("node-phone"), 1, "the seeded link is cut by node");
    assert.equal(peerLinks().length, 0, "no link to the revoked device remains");
    assert.equal(dropPeer("node-phone"), 0, "dropping again is a no-op");
  } finally {
    await stopPeers();
  }
});
