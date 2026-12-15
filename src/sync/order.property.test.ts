/**
 * Property suite: chain order, merge determinism and the memory store.
 *
 * The invariants are the ones convergence rests on, stated for the event
 * sets nodes actually hold (unique ids; the same id is the same event):
 * the branch comparator is a total order, the canonical projection of a
 * set does not depend on the order a node received it in, merging shards
 * of a set in any order or grouping projects to the same chain, and the
 * store only ever appends. Nothing here picks a winner between competing
 * events — conflict semantics is an owner decision (docs/decisions.md);
 * these properties hold today without one.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkProperty, type Rng } from "../testing/property.js";
import { createMemoryStore } from "./memory-store.js";
import { canonicalChain, canonicalIds, compareBranches, sameEvents } from "./order.js";
import type { Event } from "./types.js";

const NODES = ["laptop", "phone", "server"] as const;

/** Events with unique ids and heavy ts/node ties, so tiebreaks do the work. */
function genEvents(rng: Rng, count: number): Event[] {
  return rng.array(count, (r, index) => ({
    v: 1 as const,
    chain: "c",
    seq: index + 1,
    id: `e${String(index)}-${r.string("abcdef0123", 3, 3)}`,
    node: r.pick(NODES),
    ts: 1_700_000_000_000 + r.int(0, 4) * 1_000,
    type: r.pick(["message", "turn_end", "invite_create"]),
    data: { index },
  }));
}

/** Content merge: union by id. Same id is the same event, by construction. */
function merge(...shards: readonly (readonly Event[])[]): Event[] {
  const byId = new Map<string, Event>();
  for (const shard of shards) for (const event of shard) byId.set(event.id, event);
  return [...byId.values()];
}

describe("property: branch order and canonical projection", () => {
  it("compareBranches is a total order: reflexive, antisymmetric, transitive", () => {
    checkProperty({ seed: 0x9a01, runs: 400 }, (rng) => genEvents(rng, rng.int(1, 12)), (events) => {
      for (const a of events) {
        assert.equal(compareBranches(a, a), 0);
        for (const b of events) {
          assert.equal(
            Math.sign(compareBranches(a, b)) + Math.sign(compareBranches(b, a)),
            0,
            "antisymmetry",
          );
          if (a.id !== b.id) assert.notEqual(compareBranches(a, b), 0, "distinct ids never tie");
          for (const c of events) {
            if (compareBranches(a, b) <= 0 && compareBranches(b, c) <= 0) {
              assert.ok(compareBranches(a, c) <= 0, "transitivity");
            }
          }
        }
      }
    });
  });

  it("canonicalChain is permutation-invariant, idempotent and lossless", () => {
    checkProperty(
      { seed: 0x9a02, runs: 400 },
      (rng) => { const events = genEvents(rng, rng.int(0, 30)); return { events, shuffled: rng.shuffle(events) }; },
      ({ events, shuffled }) => {
        const canonical = canonicalChain(events);
        assert.deepEqual(
          [...canonical.map((e) => e.id)].sort(),
          [...events.map((e) => e.id)].sort(),
          "same multiset of ids out as in",
        );
        assert.deepEqual(canonicalChain(canonical), canonical, "idempotent");
        assert.deepEqual(canonicalChain(shuffled), canonical, "shuffled input, same chain");
        assert.deepEqual(canonicalChain([...events].reverse()), canonical, "reversed input, same chain");
        for (let i = 1; i < canonical.length; i++) {
          assert.ok(compareBranches(canonical[i - 1] as Event, canonical[i] as Event) < 0, "strictly sorted");
        }
      },
    );
  });

  it("canonicalChain does not mutate its input", () => {
    checkProperty({ seed: 0x9a03, runs: 200 }, (rng) => genEvents(rng, rng.int(0, 20)), (events) => {
      const before = events.map((e) => e.id);
      canonicalChain(events);
      assert.deepEqual(events.map((e) => e.id), before);
    });
  });

  it("merging shards in any order or grouping projects to the same chain", () => {
    checkProperty({ seed: 0x9a04, runs: 400 }, (rng) => {
      const events = genEvents(rng, rng.int(0, 24));
      const shards: Event[][] = [[], [], []];
      for (const event of events) {
        // Overlapping shards: an event may land in several, as gossip does.
        for (const shard of shards) if (rng.bool(0.6)) shard.push(event);
        if (!shards.some((s) => s.includes(event))) (shards[0] as Event[]).push(event);
      }
      return { events, shards: shards.map((s) => rng.shuffle(s)) };
    }, ({ events, shards }) => {
      const [a, b, c] = shards as [Event[], Event[], Event[]];
      const whole = canonicalIds(events);
      assert.deepEqual(canonicalIds(merge(a, b, c)), whole, "union of shards is the whole set");
      assert.deepEqual(canonicalIds(merge(c, a, b)), whole, "merge order does not matter");
      assert.deepEqual(canonicalIds(merge(merge(a, b), c)), whole, "grouping does not matter");
      assert.deepEqual(canonicalIds(merge(a, a, b, c, c)), whole, "re-merging is idempotent");
    });
  });

  it("sameEvents is an equivalence on id multisets, blind to seq and order", () => {
    checkProperty({ seed: 0x9a05, runs: 400 }, (rng) => {
      const events = genEvents(rng, rng.int(0, 16));
      const resequenced = rng.shuffle(events).map((e, i) => ({ ...e, seq: i + 1 }));
      const dropped = events.slice(1);
      return { events, resequenced, dropped };
    }, ({ events, resequenced, dropped }) => {
      assert.ok(sameEvents(events, events), "reflexive");
      assert.ok(sameEvents(events, resequenced), "same ids, any seq/order");
      assert.ok(sameEvents(resequenced, events), "symmetric");
      if (events.length > 0) assert.ok(!sameEvents(events, dropped), "a missing event is not the same");
      assert.ok(!sameEvents(events, [...events, ...(events[0] ? [events[0]] : [])]) || events.length === 0,
        "an extra copy is not the same set");
    });
  });
});

describe("property: memory store append-only invariants", () => {
  it("batched appends with duplicate replays land exactly the input chain", () => {
    checkProperty({ seed: 0x9a06, runs: 300 }, (rng) => {
      const events = genEvents(rng, rng.int(0, 30));
      const cuts = rng.array(rng.int(0, 5), (r) => r.int(0, events.length)).sort((x, y) => x - y);
      return { events, cuts, replayAt: rng.int(0, events.length) };
    }, ({ events, cuts, replayAt }) => {
      const store = createMemoryStore({ chain: "c", nodeId: "laptop" });
      const seen: string[] = [];
      store.subscribe((e) => seen.push(e.id));
      let from = 0;
      for (const cut of [...cuts, events.length]) {
        const batch = events.slice(from, cut);
        const outcomes = store.appendBatch?.(batch) ?? [];
        assert.deepEqual(outcomes, batch.map(() => ({ status: "appended" })), "outcomes align with input");
        from = cut;
        // Replay an already-held prefix: duplicates, never overwrites.
        for (const event of events.slice(0, Math.min(replayAt, from))) {
          assert.deepEqual(store.append(event), { status: "duplicate" });
        }
      }
      assert.equal(store.head(), events.length);
      assert.deepEqual(store.all(), events);
      assert.deepEqual(seen, events.map((e) => e.id), "subscribers see each append once, in seq order");
      for (const [index, event] of events.entries()) {
        assert.equal(store.idAt(index + 1), event.id);
        assert.ok(store.has(event.id));
      }
      assert.equal(store.idAt(events.length + 1), undefined);
    });
  });

  it("since/sinceBatch/eventsOfType are exact slices, even for odd bounds", () => {
    checkProperty({ seed: 0x9a07, runs: 300 }, (rng) => ({
      events: genEvents(rng, rng.int(0, 20)),
      from: rng.int(-3, 25),
      limit: rng.int(-3, 25),
      type: rng.pick(["message", "turn_end", "invite_create", "absent"]),
    }), ({ events, from, limit, type }) => {
      const store = createMemoryStore({ chain: "c", nodeId: "laptop", events });
      const since = events.filter((e) => e.seq >= Math.max(0, from));
      assert.deepEqual(store.since(from), since);
      assert.deepEqual(store.sinceBatch?.(from, limit), since.slice(0, Math.max(0, limit)),
        "a negative limit is an empty page, never a slice from the end");
      assert.deepEqual(store.eventsOfType?.(type), events.filter((e) => e.type === type));
    });
  });

  it("a conflict or a gap never overwrites or moves the head", () => {
    checkProperty({ seed: 0x9a08, runs: 300 }, (rng) => ({
      events: genEvents(rng, rng.int(1, 20)),
      at: rng.int(0, 19),
      gap: rng.int(2, 10),
    }), ({ events, at, gap }) => {
      const store = createMemoryStore({ chain: "c", nodeId: "laptop", events });
      const index = at % events.length;
      const rival = { ...(events[index] as Event), id: "rival-id", node: "phone" };
      assert.deepEqual(store.append(rival), { status: "conflict", existingId: events[index]?.id });
      assert.throws(() => store.append({ ...rival, id: "gap-id", seq: events.length + gap }), /store gap/);
      assert.equal(store.head(), events.length, "head unmoved");
      assert.deepEqual(store.all(), events, "chain untouched");
      assert.ok(!store.has("rival-id") && !store.has("gap-id"));
    });
  });
});
