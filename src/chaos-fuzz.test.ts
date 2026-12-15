/**
 * Seeded fuzz over the hostile-input surfaces: frame parsing, protocol
 * validation, provider chunk folding and replication delivery. The seed
 * is fixed, so a failure reproduces exactly; the assertions are the
 * contract — parsers never throw, validation only ever throws
 * ProtocolError, chunk folding only ever throws ProviderError, and a
 * replication session fed garbage ends failed or live, never wedged,
 * with the store holding only whole events.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ProtocolError, validateEvent, validateFrame } from "./protocol/validate.js";
import { ProviderError } from "./providers/adapter.js";
import { applyPayload, type Stream } from "./providers/openai-compat.js";
import { createMemoryStore } from "./sync/memory-store.js";
import { ReplicationSession } from "./sync/replicate.js";
import type { Frame, Logger, PeerTransport } from "./sync/types.js";
import { parseFrame } from "./transport/parse.js";

/** Deterministic PRNG (mulberry32): same seed, same fuzz, every run. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const JUNK: unknown[] = [
  null,
  undefined,
  true,
  0,
  -1,
  1.5,
  Number.NaN,
  Number.MAX_SAFE_INTEGER,
  "",
  "x",
  "message",
  "future_thing",
  "not a token!",
  "x".repeat(10_000),
  [],
  [null],
  [1, 2, 3],
  {},
  { t: "append" },
  { v: 1, chain: "c", seq: 1, id: "1", node: "n", ts: 1, type: "message", data: null },
  { nested: { deep: [1, { two: 2 }] } },
];

function mutate(random: () => number, base: unknown, depth = 0): unknown {
  if (depth > 3 || random() < 0.3) {
    return JUNK[Math.floor(random() * JUNK.length)];
  }
  if (Array.isArray(base)) {
    const copy = [...base];
    const index = Math.floor(random() * Math.max(1, copy.length));
    copy[index] = mutate(random, copy[index], depth + 1);
    if (random() < 0.2) copy.push(JUNK[Math.floor(random() * JUNK.length)]);
    return copy;
  }
  if (typeof base === "object" && base !== null) {
    const copy: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    const keys = Object.keys(copy);
    const key = keys[Math.floor(random() * keys.length)] ?? "x";
    if (random() < 0.15) delete copy[key];
    else copy[key] = mutate(random, copy[key], depth + 1);
    return copy;
  }
  return JUNK[Math.floor(random() * JUNK.length)];
}

const EVENT = {
  v: 1,
  chain: "conversation",
  seq: 1,
  id: "e-1",
  node: "b",
  ts: 1_700_000_000_000,
  type: "message",
  data: { text: "hello" },
};
const FRAME = { t: "append", event: EVENT };
const CHUNK = {
  choices: [
    {
      delta: {
        content: "hi",
        tool_calls: [{ index: 0, id: "c1", function: { name: "echo", arguments: "{}" } }],
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 3, completion_tokens: 2 },
};

describe("seeded fuzz", () => {
  it("parseFrame never throws on mutated frames", () => {
    const random = rng(0xc0ffee);
    for (let i = 0; i < 2_000; i += 1) {
      const raw = JSON.stringify(mutate(random, FRAME)) ?? "null";
      const parsed = parseFrame(raw);
      assert.equal(typeof parsed.ok, "boolean");
    }
    // Raw byte garbage too, not only JSON-shaped mutations.
    for (let i = 0; i < 500; i += 1) {
      const bytes = Array.from({ length: Math.floor(random() * 200) }, () =>
        String.fromCharCode(Math.floor(random() * 256)),
      ).join("");
      assert.equal(typeof parseFrame(bytes).ok, "boolean");
    }
  });

  it("validation only ever throws ProtocolError", () => {
    const random = rng(0xbadc0de);
    for (let i = 0; i < 2_000; i += 1) {
      try {
        validateEvent(mutate(random, EVENT));
      } catch (error) {
        assert.ok(error instanceof ProtocolError, String(error));
      }
      try {
        validateFrame(mutate(random, FRAME));
      } catch (error) {
        assert.ok(error instanceof ProtocolError, String(error));
      }
    }
  });

  it("provider chunk folding only ever throws ProviderError", () => {
    const random = rng(0xfeed);
    for (let i = 0; i < 2_000; i += 1) {
      const state: Stream = { content: "", calls: new Map(), usage: null };
      try {
        applyPayload(state, JSON.stringify(mutate(random, CHUNK)) ?? "null", {
          onDelta: undefined,
          onReasoning: undefined,
        });
      } catch (error) {
        assert.ok(error instanceof ProviderError, String(error));
      }
      assert.ok(state.calls.size <= 64);
    }
  });

  it("replication fed mutated frames never throws and stores only whole events", () => {
    const quiet: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
    const random = rng(0x5eed);
    for (let round = 0; round < 50; round += 1) {
      const store = createMemoryStore({ chain: "conversation", nodeId: "a" });
      let handler: ((raw: string) => void) | undefined;
      const transport: PeerTransport = {
        label: "fuzz-peer",
        send: (_frame: Frame) => true,
        close: () => undefined,
        onMessage: (next) => {
          handler = next;
        },
        onClose: () => undefined,
      };
      const session = new ReplicationSession({ store, transport, logger: quiet });
      session.start();
      for (let i = 0; i < 40; i += 1) {
        const frame = mutate(random, FRAME);
        handler?.(JSON.stringify(frame) ?? "null");
      }
      assert.ok(
        session.status === "live" || session.status === "failed" || session.status === "idle",
        session.status,
      );
      const all = store.all();
      assert.deepEqual(
        all.map((event) => event.seq),
        all.map((_, index) => index + 1),
        "stored seqs are contiguous from 1",
      );
      assert.equal(new Set(all.map((event) => event.id)).size, all.length, "no duplicate ids");
      session.close();
    }
  });
});
