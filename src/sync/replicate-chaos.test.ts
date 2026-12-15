/**
 * Chaos on the replication link: huge events, dropped frames, replayed and
 * out-of-order delivery, a peer that renames itself mid-link, and floods.
 * The daemon must neither crash nor wedge: whatever was dropped is
 * re-offered, whatever was duplicated is deduped, and bounds fail the
 * session instead of the process.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createMemoryStore, type MemoryStore } from "./memory-store.js";
import { ReplicationSession } from "./replicate.js";
import type { Event, Frame, Logger, PeerTransport } from "./types.js";

const quietLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function event(seq: number, node: string, data: unknown = { seq }): Event {
  return {
    v: 1,
    chain: "conversation",
    seq,
    id: `${node}-${String(seq)}`,
    node,
    ts: 1_700_000_000_000 + seq,
    type: "message",
    data,
  };
}

class FakeTransport implements PeerTransport {
  readonly label = "peer";
  readonly sent: Frame[] = [];
  closedWith: string | undefined;
  /** Refuse the next N sends, the way a full send buffer does. */
  refuseNext = 0;
  private messageHandler: ((raw: string) => void) | undefined;
  private closeHandler: ((reason?: string) => void) | undefined;

  send(frame: Frame): boolean {
    if (this.refuseNext > 0) {
      this.refuseNext -= 1;
      return false;
    }
    if (this.closedWith !== undefined) return false;
    this.sent.push(frame);
    return true;
  }

  close(reason?: string): void {
    this.closedWith = reason ?? "closed";
  }

  onMessage(handler: (raw: string) => void): void {
    this.messageHandler = handler;
  }

  onClose(handler: (reason?: string) => void): void {
    this.closeHandler = handler;
  }

  deliver(frame: unknown): void {
    this.messageHandler?.(typeof frame === "string" ? frame : JSON.stringify(frame));
  }

  drop(): void {
    this.closeHandler?.("socket died");
  }

  sentEvents(): Event[] {
    const out: Event[] = [];
    for (const frame of this.sent) {
      if (frame.t === "events") out.push(...frame.events);
      if (frame.t === "append") out.push(frame.event);
    }
    return out;
  }
}

function session(store: MemoryStore, transport: FakeTransport): ReplicationSession {
  const created = new ReplicationSession({ store, transport, logger: quietLogger });
  created.start();
  transport.sent.length = 0;
  return created;
}

describe("replication chaos", () => {
  it("catch-up frames are byte-bounded however large the events are", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const blob = "x".repeat(400_000);
    for (let seq = 1; seq <= 6; seq += 1) local.append(event(seq, "a", { blob }));
    const transport = new FakeTransport();
    session(local, transport);
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 0 });
    const frames = transport.sent.filter((frame) => frame.t === "events");
    assert.ok(frames.length >= 3, `expected byte-split frames, got ${String(frames.length)}`);
    for (const frame of frames) {
      assert.ok(
        JSON.stringify(frame).length < 1_300_000,
        "no catch-up frame may approach the peer payload cap",
      );
    }
    assert.deepEqual(
      transport.sentEvents().map((entry) => entry.seq),
      [1, 2, 3, 4, 5, 6],
      "every event still travels, in order",
    );
  });

  it("a single event larger than the frame budget travels alone", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    local.append(event(1, "a", { blob: "x".repeat(3_000_000) }));
    local.append(event(2, "a"));
    const transport = new FakeTransport();
    session(local, transport);
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 0 });
    assert.deepEqual(
      transport.sentEvents().map((entry) => entry.seq),
      [1, 2],
    );
    const first = transport.sent.find((frame) => frame.t === "events");
    assert.equal(first?.t === "events" ? first.events.length : 0, 1);
  });

  it("a dropped live frame is re-offered by the next event, not skipped for ever", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport();
    session(local, transport);
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 0 });
    transport.sent.length = 0;

    transport.refuseNext = 1;
    local.append(event(1, "a"));
    assert.deepEqual(transport.sentEvents(), [], "the refused frame never left");

    local.append(event(2, "a"));
    assert.deepEqual(
      transport.sentEvents().map((entry) => entry.seq),
      [1, 2],
      "the gap is noticed and both events are re-offered",
    );
  });

  it("a dropped catch-up frame does not advance what the peer is believed to have", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    for (let seq = 1; seq <= 3; seq += 1) local.append(event(seq, "a"));
    const transport = new FakeTransport();
    session(local, transport);
    transport.refuseNext = 1;
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 0 });
    assert.deepEqual(transport.sentEvents(), []);
    // The peer asks again (its next hello); everything is re-offered.
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 0 });
    assert.deepEqual(
      transport.sentEvents().map((entry) => entry.seq),
      [1, 2, 3],
    );
  });

  it("duplicate, replayed and out-of-order events converge exactly once", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport();
    const created = session(local, transport);
    // Out of order inside one frame, then the whole frame replayed, then
    // single appends replayed again.
    transport.deliver({
      t: "events",
      events: [event(3, "b"), event(1, "b"), event(2, "b")],
    });
    transport.deliver({
      t: "events",
      events: [event(3, "b"), event(1, "b"), event(2, "b")],
    });
    transport.deliver({ t: "append", event: event(2, "b") });
    transport.deliver({ t: "append", event: event(4, "b") });
    transport.deliver({ t: "append", event: event(4, "b") });
    assert.equal(created.status, "live");
    assert.deepEqual(
      local.all().map((entry) => entry.id),
      ["b-1", "b-2", "b-3", "b-4"],
    );
  });

  it("a hello naming a different node mid-link is ignored", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    local.append(event(1, "a"));
    const transport = new FakeTransport();
    session(local, transport);
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 1 });
    transport.sent.length = 0;
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "mallory", haveSeq: 0 });
    assert.deepEqual(transport.sent, [], "the impersonating hello gets no catch-up");
  });

  it("malformed frames fail the session, never throw through the handler", () => {
    const bad = [
      "not json",
      "null",
      "[]",
      '{"t":"append","event":{"v":1,"chain":"conversation","seq":1,"id":"x","ts":1,"type":"message","data":null}}',
      '{"t":"append","event":{"v":1,"chain":"conversation","seq":1,"id":"x","node":"b","ts":1,"type":"message"}}',
      `{"t":"append","event":{"v":1,"chain":"conversation","seq":1,"id":"${"x".repeat(600)}","node":"b","ts":1,"type":"message","data":null}}`,
    ];
    for (const raw of bad) {
      const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
      const transport = new FakeTransport();
      const created = session(local, transport);
      transport.deliver(raw);
      assert.equal(created.status, "failed", raw.slice(0, 60));
      assert.equal(local.head(), 0);
    }
  });

  it("a flood of huge buffered events fails the session by bytes, not only count", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport();
    const created = session(local, transport);
    const blob = "x".repeat(2_000_000);
    // Seq 1 never arrives; siblings pile up behind the gap.
    for (let seq = 2; seq <= 60 && created.status !== "failed"; seq += 1) {
      transport.deliver({ t: "append", event: event(seq, "b", { blob }) });
    }
    assert.equal(created.status, "failed");
    assert.equal(created.buffered, 0, "the buffer is dropped with the session");
    assert.equal(local.head(), 0);
  });

  it("peer disconnect mid-turn of sync loses nothing already applied", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport();
    const created = session(local, transport);
    transport.deliver({ t: "events", events: [event(1, "b"), event(2, "b"), event(4, "b")] });
    transport.drop();
    assert.equal(created.status, "closed");
    assert.deepEqual(
      local.all().map((entry) => entry.seq),
      [1, 2],
      "applied events stay; the buffered one is not half-applied",
    );
    // Frames after the drop are ignored, not applied to a dead session.
    transport.deliver({ t: "append", event: event(3, "b") });
    assert.equal(local.head(), 2);
  });
});
