/**
 * Clock skew on the turn lock: a peer whose clock is far ahead must not
 * wedge every turn as "busy" until our wall clock catches up, and a peer
 * whose clock is far behind must not hold a turn it already lost.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Presence } from "../sync/presence.js";
import type { Event } from "../sync/types.js";
import { deriveTurnState, isTurnExpired } from "./lock.js";
import type { Event as TurnEvent } from "./types.js";

const NOW = 1_700_000_000_000;
const TTL = 5 * 60_000;

function turnStart(ts: number, node = "skewed"): TurnEvent {
  return {
    v: 1,
    chain: "c",
    seq: 1,
    id: "start",
    node,
    ts,
    type: "turn_start",
    data: {},
  } as TurnEvent;
}

describe("turn lock clock skew", () => {
  it("activity years in the future expires instead of wedging the chain", () => {
    const state = deriveTurnState([turnStart(NOW + 10 * 365 * 86_400_000)], {
      now: NOW,
      ttlMs: TTL,
    });
    assert.equal(state.open, false);
    assert.equal(state.expired, true);
  });

  it("skew inside one TTL still counts as a live turn", () => {
    const state = deriveTurnState([turnStart(NOW + TTL - 1_000)], {
      now: NOW,
      ttlMs: TTL,
    });
    assert.equal(state.open, true);
    assert.equal(isTurnExpired(state, NOW, TTL), false);
  });

  it("activity far in the past is expired, as before", () => {
    const state = deriveTurnState([turnStart(NOW - 10 * 365 * 86_400_000)], {
      now: NOW,
      ttlMs: TTL,
    });
    assert.equal(state.open, false);
    assert.equal(state.expired, true);
  });

  it("isTurnExpired applies the same future rule", () => {
    const state = deriveTurnState([turnStart(NOW + 10 * TTL)], { ttlMs: TTL, now: NOW + 10 * TTL });
    assert.equal(state.open, true);
    assert.equal(isTurnExpired(state, NOW, TTL), true);
  });
});

describe("presence flood", () => {
  it("distinct sender names cannot grow the map without bound", () => {
    const presence = new Presence({ now: () => NOW });
    for (let i = 0; i < 5_000; i += 1) {
      const event: Event = {
        v: 1,
        chain: "c",
        seq: i + 1,
        id: `e-${String(i)}`,
        node: `node-${String(i)}`,
        ts: NOW,
        type: "message",
        data: null,
      };
      presence.seeEvent(event);
    }
    const snapshot = presence.snapshot();
    assert.ok(
      snapshot.live.length + snapshot.stale.length <= 256,
      `presence kept ${String(snapshot.live.length + snapshot.stale.length)} records`,
    );
    assert.equal(presence.isLive("node-4999"), true, "the newest sender is remembered");
  });
});
