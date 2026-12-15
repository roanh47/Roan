/**
 * Chaos on device_req: a peer flooding requests must not spawn unbounded
 * processes or make every request re-parse the whole chain for grants.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createMemoryStore } from "../sync/memory-store.js";
import type { Event } from "../sync/types.js";
import { receiveDeviceRequest, type DeviceResultPayload } from "./server.js";

const CHAIN = "conversation";

function grant(seq: number): Event {
  return {
    v: 1,
    chain: CHAIN,
    seq,
    id: `grant-${String(seq)}`,
    node: "owner",
    ts: 1_700_000_000_000 + seq,
    type: "device_grant",
    data: { node: "b", enabled: true },
  };
}

describe("device_req chaos", () => {
  it("a flood runs at most four commands at once and refuses the rest", async () => {
    const store = createMemoryStore({ chain: CHAIN, nodeId: "b", events: [grant(1)] });
    let running = 0;
    let peak = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = async (): Promise<string> => {
      running += 1;
      peak = Math.max(peak, running);
      await gate;
      running -= 1;
      return "ok";
    };
    const frame = { t: "device_req" as const, chain: CHAIN, node: "b", command: "uptime" };
    const pending = Array.from({ length: 12 }, () =>
      receiveDeviceRequest(frame, { store, chain: CHAIN, self: "b", run }),
    );
    // Let the refused ones land their result events while four run.
    await new Promise((resolve) => setTimeout(resolve, 50));
    release?.();
    await Promise.all(pending);
    assert.ok(peak <= 4, `peak concurrency was ${String(peak)}`);
    const results = store
      .all()
      .filter((event) => event.type === "device_result")
      .map((event) => event.data as DeviceResultPayload);
    assert.equal(results.length, 12, "every request is answered, refused or not");
    assert.equal(results.filter((result) => result.accepted).length, 4);
    assert.equal(
      results.filter((result) => !result.accepted && /too many/.test(result.reason ?? "")).length,
      8,
    );
  });

  it("grants are read by type, not by parsing the whole chain", async () => {
    const backing = createMemoryStore({ chain: CHAIN, nodeId: "b", events: [grant(1)] });
    const store = {
      ...backing,
      since: (): never => {
        throw new Error("whole-chain read on the device_req path");
      },
    };
    await receiveDeviceRequest(
      { t: "device_req", chain: CHAIN, node: "b", command: "uptime" },
      { store, chain: CHAIN, self: "b", run: () => "owner" },
    );
    const results = backing
      .all()
      .filter((event) => event.type === "device_result")
      .map((event) => event.data as DeviceResultPayload);
    assert.deepEqual(results, [
      { node: "b", command: "uptime", accepted: true, output: "owner" },
    ]);
  });
});
