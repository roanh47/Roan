/**
 * Chaos: a link that dies while the chain is still being handed over.
 *
 * The first connection drops in the middle of a backfill. A new connection is
 * opened against the same two stores, exactly what `PeerClient` does when it
 * reconnects, and the chain has to catch up from where it stopped — not from
 * zero, and not by skipping the events that were in flight when the socket
 * died.
 *
 * This is the failure the phone showed: it connected at seq 0, the link closed
 * with 1006 before the backlog landed, and nothing ever caught up. A reconnect
 * has to be enough.
 */

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { it } from "node:test";
import { WebSocket, WebSocketServer } from "ws";

import { createMemoryStore, type MemoryStore } from "../../src/sync/memory-store.js";
import { replicate, type ReplicationSession } from "../../src/sync/replicate.js";
import { webSocketTransport } from "../../src/sync/ws-transport.js";
import type { Event, Logger, PeerTransport } from "../../src/sync/types.js";

const quietLogger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const CHAIN = "chaos";

function event(seq: number, node: string): Event {
  return {
    v: 1,
    chain: CHAIN,
    seq,
    id: `${node}-${String(seq)}`,
    node,
    ts: 1_700_000_000_000 + seq,
    type: "message",
    data: { seq },
  };
}

function seed(store: MemoryStore, count: number, node: string): void {
  for (let seq = store.head() + 1; seq <= count; seq += 1) {
    assert.equal(store.append(event(seq, node)).status, "appended");
  }
}

async function until(check: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

interface Link {
  sessions: ReplicationSession[];
  transports: PeerTransport[];
  /** Kill the sockets the way a process death does: no close frame, no goodbye. */
  cut(): void;
  close(): Promise<void>;
}

/** One link between two stores, the same shape `peers.ts` builds from two sockets. */
async function connect(
  local: MemoryStore,
  remote: MemoryStore,
  onLocalConflict?: () => void,
): Promise<Link> {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const address = server.address() as AddressInfo;

  const sessions: ReplicationSession[] = [];
  const transports: PeerTransport[] = [];

  server.on("connection", (socket) => {
    const transport = webSocketTransport(socket, "server");
    transports.push(transport);
    sessions.push(replicate({ store: remote, transport, logger: quietLogger }));
  });

  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const clientTransport = webSocketTransport(client, "client");
  transports.push(clientTransport);
  sessions.push(
    replicate({
      store: local,
      transport: clientTransport,
      logger: quietLogger,
      ...(onLocalConflict === undefined ? {} : { onConflict: onLocalConflict }),
    }),
  );

  return {
    sessions,
    transports,
    cut() {
      // A process death stops applying what is already queued, not just the
      // socket: close the sessions first, then kill the sockets.
      for (const session of sessions) session.close();
      for (const socket of server.clients) socket.terminate();
      client.terminate();
    },
    async close() {
      for (const session of sessions) session.close();
      for (const transport of transports) {
        try {
          transport.close();
        } catch {
          // already gone
        }
      }
      // A ws server waits for its sockets before `close` resolves; a socket that
      // is already half-dead must not hold the test window open.
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

it("a link dropped mid-backfill catches up on the next link", { timeout: 45_000 }, async () => {
  const seedCount = 400;
  const local = createMemoryStore({ chain: CHAIN, nodeId: "a" });
  const remote = createMemoryStore({ chain: CHAIN, nodeId: "b" });
  seed(local, seedCount, "a");

  // Cut from inside the receiving store: the moment the joiner has applied 100
  // events, the socket dies the way the phone's did (1006, no close frame). This
  // is deterministic; polling for "mid-backfill" would race a fast loopback.
  let link: Link | null = null;
  let cut = false;
  const apply = remote.append.bind(remote);
  remote.append = (event) => {
    const outcome = apply(event);
    if (!cut && remote.head() >= 100) {
      cut = true;
      link?.cut();
    }
    return outcome;
  };
  // Catch-up now applies whole frames through appendBatch; the cut has to
  // hook that path too, or the backfill lands in batches the append hook
  // never sees.
  const applyBatch = remote.appendBatch?.bind(remote);
  if (applyBatch !== undefined) {
    remote.appendBatch = (batch) => {
      const outcomes = applyBatch(batch);
      if (!cut && remote.head() >= 100) {
        cut = true;
        link?.cut();
      }
      return outcomes;
    };
  }

  link = await connect(local, remote);
  await until(() => cut, "the receiver to be cut off mid-backfill");
  const landed = remote.head();
  assert.ok(landed > 0 && landed < seedCount, `the link should die before the whole chain is there (landed ${String(landed)})`);
  await link.close();

  // Reconnect to the same stores: this is the second half of the phone's story,
  // which never happened because the daemon did not survive.
  const second = await connect(local, remote);
  try {
    await until(() => remote.head() === seedCount, "the joiner to catch up to the full chain");
    assert.deepEqual(
      remote.all().map((entry) => entry.id),
      local.all().map((entry) => entry.id),
      "the dropped link must not lose or reorder an event",
    );
  } finally {
    await second.close();
  }
});

it("two drops in a row still converge, and a live write after reconnecting travels", { timeout: 45_000 }, async () => {
  const local = createMemoryStore({ chain: CHAIN, nodeId: "a" });
  const remote = createMemoryStore({ chain: CHAIN, nodeId: "b" });

  // Two short links, each carrying a little history.
  for (let round = 0; round < 2; round += 1) {
    seed(local, local.head() + 25, "a");
    const link = await connect(local, remote);
    await until(() => remote.head() >= local.head() - 10, `round ${String(round)} to hand over most of the chain`);
    await link.close();
  }

  const final = await connect(local, remote);
  try {
    await until(() => remote.head() === local.head(), "the joiner to finish the chain");
    // A write on the far side after all the churn reaches the origin.
    seed(local, local.head() + 1, "a");
    await until(() => remote.head() === local.head(), "a live event after reconnecting to arrive");
    assert.deepEqual(
      remote.all().map((entry) => entry.id),
      local.all().map((entry) => entry.id),
    );
  } finally {
    await final.close();
  }
});

it("three nodes in a mesh converge, and a write in the middle reaches both sides", { timeout: 45_000 }, async () => {
  const seedCount = 400;
  const a = createMemoryStore({ chain: CHAIN, nodeId: "a" });
  const b = createMemoryStore({ chain: CHAIN, nodeId: "b" });
  const c = createMemoryStore({ chain: CHAIN, nodeId: "c" });
  seed(a, seedCount, "a");

  // A full mesh, like three devices that each dial each other.
  const ab = await connect(a, b);
  const bc = await connect(b, c);
  const ac = await connect(a, c);
  try {
    await until(
      () => a.head() === seedCount && b.head() === seedCount && c.head() === seedCount,
      "all three nodes to hold the chain",
      20_000,
    );
    assert.deepEqual(b.all().map((e) => e.id), a.all().map((e) => e.id));
    assert.deepEqual(c.all().map((e) => e.id), a.all().map((e) => e.id));

    // A write on the middle node has to reach both ends.
    seed(b, seedCount + 1, "b");
    await until(
      () => a.head() === seedCount + 1 && c.head() === seedCount + 1,
      "the write on the middle node to reach both ends",
    );
    assert.deepEqual(a.all().map((e) => e.id), b.all().map((e) => e.id));
    assert.deepEqual(c.all().map((e) => e.id), b.all().map((e) => e.id));
  } finally {
    await Promise.all([ab.close(), bc.close(), ac.close()]);
  }
});
