import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMemoryStore, type MemoryStore } from "./memory-store.js";
import { ReplicationSession, replicate } from "./replicate.js";
import type { ConflictReport, Event, Frame, Logger, PeerTransport } from "./types.js";

const quietLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function captureLogger(): Logger & { errors: string[] } {
  const errors: string[] = [];
  return {
    errors,
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: (message: string) => {
      errors.push(message);
    },
  };
}

function event(seq: number, node: string, id = `${node}-${seq}`): Event {
  return { v: 1, chain: "conversation", seq, id, node, ts: 1_700_000_000_000 + seq, type: "note", data: { seq } };
}

function seed(store: MemoryStore, count: number, node = store.nodeId): void {
  for (let seq = store.head() + 1; seq <= count; seq++) {
    store.append(event(seq, node));
  }
}

function seqs(store: MemoryStore): number[] {
  return store.all().map((e) => e.seq);
}

class FakeTransport implements PeerTransport {
  readonly label: string;
  readonly sent: Frame[] = [];
  closedWith: string | undefined;
  private messageHandler: ((raw: string) => void) | undefined;
  private closeHandler: ((reason?: string) => void) | undefined;

  constructor(label: string) {
    this.label = label;
  }

  send(frame: Frame): void {
    if (this.closedWith !== undefined) return;
    this.sent.push(frame);
  }

  close(reason?: string): void {
    if (this.closedWith !== undefined) return;
    this.closedWith = reason ?? "closed";
  }

  onMessage(handler: (raw: string) => void): void {
    this.messageHandler = handler;
  }

  onClose(handler: (reason?: string) => void): void {
    this.closeHandler = handler;
  }

  /** Test hook: pretend the peer sent this frame. */
  deliver(frame: Frame | string): void {
    const raw = typeof frame === "string" ? frame : JSON.stringify(frame);
    this.messageHandler?.(raw);
  }

  /** Test hook: pretend the connection drops. */
  drop(reason = "peer gone"): void {
    this.closedWith = reason;
    this.closeHandler?.(reason);
  }

  lastFrame(): Frame | undefined {
    return this.sent[this.sent.length - 1];
  }
}

/** Two transports that pass frames straight to each other, like two ends of a socket. */
function link(): [FakeTransport, FakeTransport] {
  const left = new FakeTransport("left");
  const right = new FakeTransport("right");
  const leftSend = left.send.bind(left);
  const rightSend = right.send.bind(right);
  left.send = (frame: Frame): void => {
    leftSend(frame);
    right.deliver(JSON.stringify(frame));
  };
  right.send = (frame: Frame): void => {
    rightSend(frame);
    left.deliver(JSON.stringify(frame));
  };
  return [left, right];
}

function setOf(store: MemoryStore): Set<string> {
  return new Set(store.all().map((e) => e.id));
}

describe("replication", () => {
  it("peer is ahead: the local side catches up, fine", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const remote = createMemoryStore({ chain: "conversation", nodeId: "b" });
    seed(remote, 5);

    const [ta, tb] = link();
    const session = replicate({ store: local, transport: ta, logger: quietLogger });
    const peer = replicate({ store: remote, transport: tb, logger: quietLogger });

    assert.deepEqual(seqs(local), [1, 2, 3, 4, 5]);
    assert.deepEqual(
      local.all().map((e) => e.id),
      remote.all().map((e) => e.id),
    );
    assert.equal(session.status, "live");
    assert.equal(peer.status, "live");

    session.close();
    peer.close();
  });

  it("peer is behind: we send what it is missing", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const remote = createMemoryStore({ chain: "conversation", nodeId: "b" });
    seed(local, 4);
    seed(remote, 1, "a");

    const [ta, tb] = link();
    const session = replicate({ store: local, transport: ta, logger: quietLogger });
    const peer = replicate({ store: remote, transport: tb, logger: quietLogger });

    assert.deepEqual(seqs(remote), [1, 2, 3, 4]);
    assert.deepEqual(seqs(local), [1, 2, 3, 4]);

    session.close();
    peer.close();
  });

  it("empty side requests the missing events with a hello", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const session = new ReplicationSession({ store: local, transport, logger: quietLogger });
    session.start();

    // Peer says it has seq 7; we have nothing.
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 7 });

    const hellos = transport.sent.filter((f) => f.t === "hello");
    assert.equal(hellos.length, 2);
    assert.equal(hellos[1]?.t === "hello" ? hellos[1].haveSeq : -1, 0);
    assert.equal(session.status, "live");

    // The same hello twice must not produce a second request.
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 7 });
    assert.equal(transport.sent.filter((f) => f.t === "hello").length, 2);

    session.close();
  });

  it("same seq but a different id becomes a branch: both events survive", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    seed(local, 3, "a");
    const transport = new FakeTransport("peer");
    const reports: ConflictReport[] = [];
    const session = new ReplicationSession({
      store: local,
      transport,
      logger: captureLogger(),
      onConflict: (report) => reports.push(report),
    });
    session.start();

    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 3 });
    // Peer sends its own seq 3 with a different id.
    transport.deliver({ t: "append", event: event(3, "b", "b-3-ander") });

    // The link stays alive and the reporting stays visible.
    assert.equal(session.status, "live");
    assert.equal(reports.length, 1);
    assert.deepEqual(reports[0], {
      kind: "seq-id-mismatch",
      chain: "conversation",
      seq: 3,
      localNode: "a",
      remoteNode: "b",
      localId: "a-3",
      remoteId: "b-3-ander",
    });
    // Our branch still sits in its place; theirs rebases behind it.
    assert.equal(local.idAt(3), "a-3");
    assert.equal(local.head(), 4);
    assert.equal(local.idAt(4), "b-3-ander");
    assert.notEqual(transport.closedWith, "conflict");

    session.close();
  });

  it("a branch inside an events batch keeps going: the rest rebases behind it", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    seed(local, 2, "a");
    const transport = new FakeTransport("peer");
    const session = new ReplicationSession({ store: local, transport, logger: quietLogger });
    session.start();

    transport.deliver({
      t: "events",
      events: [event(2, "b", "b-2-ander"), event(3, "b")],
    });

    assert.equal(session.status, "live");
    assert.equal(local.head(), 4);
    assert.equal(local.idAt(3), "b-2-ander");
    assert.equal(local.idAt(4), "b-3");
    session.close();
  });

  it("two writers on the same seq: both sides keep both branches", () => {
    // The mirror contract: each side keeps its own branch in place and
    // rebases the other behind it. Both events then exist everywhere.
    const left = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const right = createMemoryStore({ chain: "conversation", nodeId: "b" });
    seed(left, 3, "a");
    right.append(event(1, "a", "a-1"));
    right.append(event(2, "a", "a-2"));
    right.append(event(3, "a", "a-3"));
    // Both write seq 4 at the same time, each with its own id.
    left.append(event(4, "a", "links-4"));
    right.append(event(4, "b", "right-4"));

    const leftTransport = new FakeTransport("right");
    const rightTransport = new FakeTransport("left");
    const leftSession = new ReplicationSession({
      store: left,
      transport: leftTransport,
      logger: quietLogger,
    });
    const rightSession = new ReplicationSession({
      store: right,
      transport: rightTransport,
      logger: quietLogger,
    });
    leftSession.start();
    rightSession.start();

    // Connect them: each other's hello and then their own divergence.
    rightTransport.deliver({ t: "hello", v: 1, chain: "conversation", node: "a", haveSeq: 4 });
    leftTransport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 4 });
    leftTransport.deliver({ t: "append", event: event(4, "b", "right-4") });
    rightTransport.deliver({ t: "append", event: event(4, "a", "links-4") });

    assert.equal(leftSession.status, "live");
    assert.equal(rightSession.status, "live");
    // Left: own branch first, then theirs.
    assert.equal(left.idAt(4), "links-4");
    assert.equal(left.idAt(5), "right-4");
    // Right: mirrored.
    assert.equal(right.idAt(4), "right-4");
    assert.equal(right.idAt(5), "links-4");
    // And neither of them has lost anything.
    assert.equal(left.head(), 5);
    assert.equal(right.head(), 5);

    leftSession.close();
    rightSession.close();
  });

  it("duplicate ids are ignored", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const session = new ReplicationSession({ store: local, transport, logger: quietLogger });
    session.start();

    const e1 = event(1, "b");
    transport.deliver({ t: "append", event: e1 });
    transport.deliver({ t: "append", event: e1 });
    transport.deliver({ t: "events", events: [e1, event(2, "b")] });

    assert.deepEqual(seqs(local), [1, 2]);
    assert.equal(local.head(), 2);
    session.close();
  });

  it("events that arrive too early are buffered until the gap closes", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const session = new ReplicationSession({ store: local, transport, logger: quietLogger });
    session.start();

    transport.deliver({ t: "append", event: event(3, "b") });
    transport.deliver({ t: "append", event: event(1, "b") });
    assert.deepEqual(seqs(local), [1]);
    assert.equal(session.buffered, 1);

    transport.deliver({ t: "append", event: event(2, "b") });
    assert.deepEqual(seqs(local), [1, 2, 3]);
    assert.equal(session.buffered, 0);
    assert.equal(local.head(), 3);
    session.close();
  });

  it("live appends keep flowing after the handshake", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const remote = createMemoryStore({ chain: "conversation", nodeId: "b" });
    const [ta, tb] = link();
    const session = replicate({ store: local, transport: ta, logger: quietLogger });
    const peer = replicate({ store: remote, transport: tb, logger: quietLogger });

    local.append(event(1, "a"));
    assert.deepEqual(seqs(remote), [1]);

    remote.append(event(2, "b"));
    assert.deepEqual(seqs(local), [1, 2]);

    // Back and forth without an echo loop: every event appears exactly once.
    local.append(event(3, "a"));
    assert.deepEqual(seqs(remote), [1, 2, 3]);
    assert.equal(remote.all().length, 3);
    assert.equal(local.all().length, 3);

    session.close();
    peer.close();
  });

  it("a local event after a gap sends a catch-up instead of a loose event", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    seed(local, 2);
    const transport = new FakeTransport("peer");
    const session = new ReplicationSession({ store: local, transport, logger: quietLogger });
    session.start();
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 0 });

    local.append(event(3, "a"));
    local.append(event(4, "a"));

    const appends = transport.sent.filter((f) => f.t === "append");
    assert.equal(appends.length, 2);
    assert.equal(session.status, "live");
    session.close();
  });

  it("a local event is pushed even when the peer says it is ahead", () => {
    // The outbound link is seeded with the peer's head, so a peer that joined
    // with more history makes `lastSentSeq` jump ahead of what we hold. A local
    // append then no longer looks like "the next seq" — and used to be dropped
    // as a catch-up that had nothing to send.
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const session = new ReplicationSession({ store: local, transport, logger: quietLogger });
    session.start();

    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 7 });
    local.append(event(1, "a"));

    const appends = transport.sent.filter((f) => f.t === "append");
    assert.equal(appends.length, 1, "the local event never left the node");
    assert.equal(appends[0]?.t === "append" ? appends[0].event.id : "", "a-1");
    assert.equal(session.status, "live");
    session.close();
  });

  it("a local event written after catching up with a peer that was ahead is pushed", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const remote = createMemoryStore({ chain: "conversation", nodeId: "b" });
    seed(remote, 7);
    const [ta, tb] = link();
    const session = replicate({ store: local, transport: ta, logger: quietLogger });
    const peer = replicate({ store: remote, transport: tb, logger: quietLogger });

    // Catching up from 0 to 7 happens in the handshake, so `lastSentSeq` ends
    // up at 7 while our own chain starts at 8.
    assert.equal(local.head(), 7);
    local.append(event(8, "a", "a-1"));
    local.append(event(9, "a", "a-2"));

    assert.equal(remote.head(), 9, "our events never reached the peer");
    assert.equal(remote.idAt(8), "a-1");
    assert.equal(remote.idAt(9), "a-2");
    assert.equal(local.head(), 9);

    session.close();
    peer.close();
  });

  it("foreign frames (tool_req) are ignored", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const errors: string[] = [];
    const session = new ReplicationSession({
      store: local,
      transport,
      logger: quietLogger,
      onError: (error) => errors.push(error.code),
    });
    session.start();

    transport.deliver('{"t":"tool_req","id":"x"}');
    assert.equal(errors.length, 0);
    assert.equal(session.status, "idle");
    session.close();
  });

  it("broken json is a protocol error", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const errors: string[] = [];
    const session = new ReplicationSession({
      store: local,
      transport,
      logger: quietLogger,
      onError: (error) => errors.push(error.code),
    });
    session.start();

    transport.deliver("{not json");
    assert.deepEqual(errors, ["bad-frame"]);
    assert.equal(session.status, "failed");
    assert.equal(transport.closedWith, "bad-frame");
  });

  it("another chain is refused", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const errors: string[] = [];
    const session = new ReplicationSession({
      store: local,
      transport,
      logger: quietLogger,
      onError: (error) => errors.push(error.code),
    });
    session.start();

    transport.deliver({ t: "hello", v: 1, chain: "other-chain", node: "b", haveSeq: 0 });
    assert.deepEqual(errors, ["chain-mismatch"]);
    assert.equal(session.status, "failed");
    assert.equal(local.head(), 0);
  });

  it("both sides equal: only an anchor, nothing changes", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const remote = createMemoryStore({ chain: "conversation", nodeId: "b" });
    seed(local, 3, "a");
    seed(remote, 3, "a");
    const before = setOf(local);

    const [ta, tb] = link();
    const session = replicate({ store: local, transport: ta, logger: quietLogger });
    const peer = replicate({ store: remote, transport: tb, logger: quietLogger });

    assert.equal(session.status, "live");
    assert.equal(peer.status, "live");
    assert.deepEqual(setOf(local), before);
    assert.equal(local.head(), 3);
    assert.equal(remote.head(), 3);

    session.close();
    peer.close();
  });
});

describe("replication robustness (round 3 batch D)", () => {
  it("a shuffled batch with duplicates lands once, in seq order", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const session = new ReplicationSession({ store: local, transport, logger: quietLogger });
    session.start();
    const batch = [event(4, "b"), event(2, "b"), event(5, "b"), event(1, "b"), event(3, "b"), event(2, "b"), event(5, "b")];
    transport.deliver({ t: "events", events: batch });
    // And the same batch again, as a reconnect resend would deliver it.
    transport.deliver({ t: "events", events: batch });
    assert.deepEqual(local.all().map((e) => e.id), ["b-1", "b-2", "b-3", "b-4", "b-5"]);
    assert.equal(session.buffered, 0);
    assert.equal(session.status, "live");
    session.close();
  });

  it("the same buffered id under two seqs waits only once", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const session = new ReplicationSession({ store: local, transport, logger: quietLogger });
    session.start();
    transport.deliver({ t: "append", event: event(3, "b", "same-id") });
    transport.deliver({ t: "append", event: event(4, "b", "same-id") });
    assert.equal(session.buffered, 1);
    transport.deliver({ t: "append", event: event(1, "b") });
    transport.deliver({ t: "append", event: event(2, "b") });
    assert.deepEqual(local.all().map((e) => e.id), ["b-1", "b-2", "same-id"]);
    session.close();
  });

  it("corrupted events are refused as bad frames, never applied", () => {
    const corrupted: unknown[] = [
      { ...event(1, "b"), ts: 1.5 },
      { ...event(1, "b"), ts: -1 },
      { ...event(1, "b"), node: "" },
      { ...event(1, "b"), type: "" },
      { ...event(1, "b"), seq: 0 },
      { ...event(1, "b"), seq: 2 ** 60 },
      { ...event(1, "b"), id: "" },
    ];
    for (const bad of corrupted) {
      const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
      const transport = new FakeTransport("peer");
      const errors: string[] = [];
      const session = new ReplicationSession({
        store: local,
        transport,
        logger: quietLogger,
        onError: (error) => errors.push(error.code),
      });
      session.start();
      transport.deliver(JSON.stringify({ t: "append", event: bad }));
      assert.deepEqual(errors, ["bad-frame"], JSON.stringify(bad));
      assert.equal(session.status, "failed");
      assert.equal(local.head(), 0);
    }
  });

  it("an events frame past the cap is refused whole", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const errors: string[] = [];
    const session = new ReplicationSession({
      store: local,
      transport,
      logger: quietLogger,
      onError: (error) => errors.push(error.code),
    });
    session.start();
    const events = Array.from({ length: 1001 }, (_, i) => event(i + 1, "b"));
    transport.deliver({ t: "events", events });
    assert.deepEqual(errors, ["bad-frame"]);
    assert.equal(local.head(), 0);
  });

  it("a store refusal fails the session instead of throwing through the socket", () => {
    const backing = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const store = {
      ...backing,
      append: (): never => {
        throw new Error("unknown event type: bogus");
      },
    };
    const transport = new FakeTransport("peer");
    const errors: string[] = [];
    const session = new ReplicationSession({
      store,
      transport,
      logger: quietLogger,
      onError: (error) => errors.push(`${error.code}: ${error.message}`),
    });
    session.start();
    // Before the fix this throw escaped handleRaw into the ws message handler.
    transport.deliver({ t: "append", event: event(1, "b") });
    assert.equal(session.status, "failed");
    assert.match(errors[0] ?? "", /invalid-event: .*unknown event type: bogus/);
    assert.equal(backing.head(), 0);
  });

  it("a flood of far-future events fails the session and drops the buffer", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const errors: string[] = [];
    const session = new ReplicationSession({
      store: local,
      transport,
      logger: quietLogger,
      onError: (error) => errors.push(error.code),
    });
    session.start();
    // Seq 1 never arrives; everything else waits. The buffer is bounded by
    // count and by distance, so this ends in a failed session, not in memory
    // growing for as long as the peer keeps sending.
    for (let seq = 2; seq <= 10_001 && session.status !== "failed"; seq++) {
      transport.deliver({ t: "append", event: event(seq, "b") });
    }
    assert.equal(session.status, "failed");
    assert.deepEqual(errors, ["invalid-event"]);
    assert.equal(session.buffered, 0, "the buffer is dropped with the session");
    assert.equal(local.head(), 0);
  });

  it("a peer dropping mid-sync loses nothing: the next link catches up from the hello", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const remote = createMemoryStore({ chain: "conversation", nodeId: "b" });
    seed(remote, 6, "b");

    // First link: only the first three events arrive, then the peer drops
    // with seq 5 buffered behind the missing 4.
    const first = new FakeTransport("peer");
    const dropped = new ReplicationSession({ store: local, transport: first, logger: quietLogger });
    dropped.start();
    first.deliver({ t: "events", events: [event(1, "b"), event(2, "b"), event(3, "b"), event(5, "b")] });
    assert.equal(local.head(), 3);
    assert.equal(dropped.buffered, 1);
    first.drop("peer gone");
    assert.equal(dropped.status, "closed");
    assert.equal(dropped.buffered, 0);

    // While it was gone both sides wrote; the reconnect hello carries the
    // heads and the missing stretch (including the once-buffered 5) arrives.
    local.append(event(4, "a", "a-4"));
    const [ta, tb] = link();
    const session = replicate({ store: local, transport: ta, logger: quietLogger });
    const peer = replicate({ store: remote, transport: tb, logger: quietLogger });
    assert.equal(session.status, "live");
    assert.equal(peer.status, "live");
    // Both branches survive on both sides (order is the mirror contract).
    assert.deepEqual(setOf(local), setOf(remote));
    assert.equal(local.head(), 7);
    assert.equal(remote.head(), 7);
    session.close();
    peer.close();
  });

  it("a send that throws on a closing socket never reaches the append caller", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const transport = new FakeTransport("peer");
    const session = new ReplicationSession({ store: local, transport, logger: quietLogger });
    session.start();
    transport.deliver({ t: "hello", v: 1, chain: "conversation", node: "b", haveSeq: 0 });
    transport.send = (): never => {
      throw new Error("socket is closing");
    };
    // The event is durable locally; the dead link is a log line, not a throw
    // the writer would read as "not written".
    assert.equal(local.append(event(1, "a")).status, "appended");
    assert.equal(local.head(), 1);
    session.close();
  });
});

describe("replication batch fast path", () => {
  it("applies a contiguous frame and falls back when an id is already held", () => {
    const local = createMemoryStore({ chain: "conversation", nodeId: "a" });
    const [ta] = link();
    const session = new ReplicationSession({ store: local, transport: ta, logger: quietLogger });
    ta.deliver({ t: "events", events: [event(1, "b"), event(2, "b"), event(3, "b")] });
    assert.deepEqual(seqs(local), [1, 2, 3]);
    // Same id as seq 2, offered at seq 4 with a new seq 5 behind it: the
    // batch path must not dedupe-and-shift seq 5 into place 4. The
    // one-by-one path ignores the duplicate and buffers 5 behind the gap.
    ta.deliver({
      t: "events",
      events: [event(4, "b", "b-2"), event(5, "b", "b-5")],
    });
    assert.deepEqual(seqs(local), [1, 2, 3]);
    assert.equal(session.buffered, 1);
    session.close();
  });
});
