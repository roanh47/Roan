import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { describeHealth } from "./health.js";
import { VERSION } from "../version.js";

/** The doctor's snapshot is safe to paste: no key, no token, home collapsed. */
test("health names the chain, head and peers and collapses the home path", () => {
  const health = describeHealth({
    version: "9.9.9",
    head: 42,
    peers: ["node-a", "node-b"],
    dataPath: join(homedir(), "data", "roan"),
    chain: "chain-1",
    node: "node-self",
    startedAt: Date.now() - 60_000,
  });
  assert.equal(health.version, "9.9.9");
  assert.equal(health.head, 42);
  assert.equal(health.peers, 2);
  assert.deepEqual(health.peerIds, ["node-a", "node-b"]);
  assert.equal(health.chain, "chain-1");
  assert.equal(health.node, "node-self");
  assert.equal(health.dataPath, "~/data/roan");
  assert.equal(health.homeCollapsed, true);
  assert.ok(health.uptimeSeconds >= 59);
});

test("health defaults are honest on an empty chain", () => {
  const health = describeHealth({ dataPath: "/tmp/roan" });
  assert.equal(health.head, 0);
  assert.equal(health.peers, 0);
  assert.equal(health.chain, null);
  assert.equal(health.version, VERSION);
  assert.equal(health.dataPath, "/tmp/roan");
});
