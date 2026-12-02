import assert from "node:assert/strict";
import test from "node:test";

import { latestProbe, PROBE_TTL_MS, testReport } from "./sync-test.js";
import type { Event } from "../protocol/types.js";
import type { PeerLinkStatus } from "./peers.js";

function event(seq: number, type: Event["type"], data: unknown, node = "a"): Event {
  return { v: 1, chain: "c", seq, id: `e${String(seq)}`, node, ts: seq, type, data };
}

function link(node: string, head: number | null, connected = true): PeerLinkStatus {
  return {
    node,
    endpoint: `inbound:${node}`,
    direction: "inbound",
    connected,
    head,
    lastSeen: 1000,
    status: "live",
  };
}

test("the newest probe is the test; an old one is history", () => {
  const now = 1_000_000;
  const fresh = event(9, "probe", { id: "p1", at: now - 1_000, by: "a" });
  const stale = event(5, "probe", { id: "p0", at: now - PROBE_TTL_MS - 1, by: "a" });
  assert.equal(latestProbe([fresh], now)?.id, "p1");
  // An older stale probe behind a fresh one does not matter.
  assert.equal(latestProbe([stale, fresh], now)?.id, "p1");
  // If the newest test is already old, there is no test to show.
  assert.equal(latestProbe([fresh, event(12, "probe", { id: "p2", at: now - PROBE_TTL_MS - 1, by: "a" })], now), null);
  assert.equal(latestProbe([stale], now), null);
  assert.equal(latestProbe([], now), null);
});

test("a device is confirmed only when its live head is at or past the probe", () => {
  const now = 1_000_000;
  const probe = event(10, "probe", { id: "p1", at: now, by: "a" });
  const events: Event[] = [event(1, "session", { id: "s" }), probe];

  const partial = testReport(events, "a", ["a", "b", "c"], [link("b", 12), link("c", 9)], now);
  assert.ok(partial);
  assert.equal(partial.ok, false);
  assert.deepEqual(partial.pending, ["c"]);
  assert.equal(partial.nodes.find((node) => node.node === "b")?.confirmed, true);
  assert.equal(partial.nodes.find((node) => node.node === "a")?.confirmed, true);

  const complete = testReport(events, "a", ["a", "b"], [link("b", 10)], now);
  assert.ok(complete);
  assert.equal(complete.ok, true);
  assert.deepEqual(complete.pending, []);

  // A device with no live link is pending, never silently confirmed.
  const offline = testReport(events, "a", ["a", "b"], [link("b", 10, false)], now);
  assert.ok(offline);
  assert.equal(offline.ok, false);
  assert.equal(offline.nodes.find((node) => node.node === "b")?.confirmed, false);
});
