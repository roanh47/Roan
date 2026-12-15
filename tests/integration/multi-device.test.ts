/**
 * Multi-device simulations: several nodes, one chain, no center.
 *
 * These run on the in-process mesh harness (`src/testing/mesh.ts`): real
 * on-disk stores, the daemon's real `ChainNodeStore`, real replication
 * sessions and the real tool relay, over queued in-memory links that can be
 * cut and healed. That proves chain behaviour across 3-4 devices; it does
 * not prove Tailscale, discovery or real sockets, which keep their own
 * tests. The model is stubbed by naming each turn's reply — no provider,
 * no API key.
 */

import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { WebSocket } from "ws";

import { foldNodeRoster } from "../../src/chain/nodes.js";
import { readSessions } from "../../src/chain/sessions.js";
import { removeNode, revokeNode } from "../../src/daemon/membership.js";
import type { Event as ProtocolEvent } from "../../src/protocol/types.js";
import {
  assertExactConvergence,
  assertSameEventSet,
  SIM_CHAIN,
  withMesh,
  type SimNode,
} from "../../src/testing/mesh.js";
import { startPeerServer } from "../../src/transport/server.js";
import { blobChunks, hashBuffer } from "../../src/workspace/blob.js";

function rosterNames(node: SimNode): string[] {
  const roster = foldNodeRoster(node.events() as unknown as ProtocolEvent[]);
  return roster.visible.map((entry) => entry.name).sort();
}

function texts(node: SimNode): string[] {
  return node
    .events()
    .filter((event) => event.type === "message" || event.type === "assistant")
    .map((event) => {
      const data = event.data as { text?: unknown } | null;
      return typeof data?.text === "string" ? data.text : "";
    });
}

it(
  "four nodes join by invite, take turns, converge exactly, and relay a tool across a partial mesh",
  { timeout: 60_000 },
  async () => {
    await withMesh(["a", "b", "c", "d"], async (mesh) => {
      const [a, b, c, d] = [mesh.node("a"), mesh.node("b"), mesh.node("c"), mesh.node("d")];

      // A creates the chain; the others join by invite, each through whoever
      // invited them, adopting the chain rather than pushing anything up.
      a.announce();
      a.turn("hello from a", "hi, this is a");
      await mesh.join("b", mesh.invite("a"), "a");
      await mesh.join("c", mesh.invite("b"), "b");
      await mesh.join("d", mesh.invite("a"), "a");

      mesh.linkAll();
      await mesh.settle("full mesh to converge after joins");
      assertExactConvergence(mesh.nodes);
      for (const node of mesh.nodes) {
        assert.deepEqual(rosterNames(node), ["a", "b", "c", "d"], `${node.name} roster`);
        assert.deepEqual(node.errors, [], `${node.name} saw no sync errors`);
      }

      // A turn on each node, one writer at a time, where the user typed.
      for (const node of mesh.nodes) {
        node.turn(`question on ${node.name}`, `answer from ${node.name}`);
        await mesh.settle(`turn on ${node.name} to reach everyone`);
        assertExactConvergence(mesh.nodes);
      }
      for (const node of mesh.nodes) {
        for (const writer of ["a", "b", "c", "d"]) {
          assert.ok(
            texts(node).includes(`answer from ${writer}`),
            `${node.name} holds the turn that ran on ${writer}`,
          );
        }
      }

      // Partial mesh a-b-c-d: no direct a-d link. A tool addressed to d must
      // still run on d, carried transitively, and answer back the same way.
      mesh.unlink("a", "c");
      mesh.unlink("a", "d");
      mesh.unlink("b", "d");
      assert.equal(mesh.isLinked("a", "d"), false);
      const written = await a.callTool("d", "write_file", {
        path: "from-a.txt",
        content: "written on d, asked from a",
      });
      assert.match(written, /from-a\.txt|written|created/i);
      assert.equal(
        await readFile(join(d.workspace, "from-a.txt"), "utf8"),
        "written on d, asked from a",
        "the tool ran on d's disk, not on a's",
      );
      await assert.rejects(stat(join(a.workspace, "from-a.txt")), "a's disk stays untouched");
      const readBack = await a.callTool("d", "read_file", { path: "from-a.txt" });
      assert.match(readBack, /written on d, asked from a/);

      await mesh.settle("relay events to settle across the partial mesh");
      assertExactConvergence(mesh.nodes);
      assert.ok(c.head() === a.head() && b.head() === a.head(), "the middle nodes carried it");
    });
  },
);

it(
  "partition then heal: both sides keep writing, nothing is lost, divergence is reported",
  { timeout: 60_000 },
  async () => {
    await withMesh(["a", "b", "c", "d"], async (mesh) => {
      mesh.linkAll();
      // One writer at a time: simultaneous announces would take the same seq
      // on several nodes and mirror, which is the partition case, not setup.
      for (const node of mesh.nodes) {
        node.announce();
        await mesh.settle(`${node.name} announcement to reach everyone`);
      }
      assertExactConvergence(mesh.nodes);

      // The mesh splits. One writer at a time within each side is all the
      // current design can enforce — neither side can see the other's turn,
      // so both sides append at the same seqs. What happens to those
      // colliding branches on heal is the owner's open conflict-semantics
      // decision (S50 in docs/manager/truth.md; the freeze variant stays
      // skipped in sync-two-nodes.test.ts). This test asserts only the
      // behaviour already documented in src/sync/order.ts and replicate.ts:
      // both branches are rebased behind the local one, every event
      // survives everywhere, and the divergence is reported, never silent.
      mesh.partition([["a", "b"], ["c", "d"]]);
      mesh.node("a").turn("a during partition", "a answered alone");
      await mesh.settle("side a-b to settle");
      mesh.node("b").turn("b during partition", "b answered alone");
      await mesh.settle("side a-b to settle again");
      mesh.node("c").turn("c during partition", "c answered alone");
      await mesh.settle("side c-d to settle");
      mesh.node("d").turn("d during partition", "d answered alone");
      await mesh.settle("side c-d to settle again");

      assertExactConvergence([mesh.node("a"), mesh.node("b")]);
      assertExactConvergence([mesh.node("c"), mesh.node("d")]);
      assert.ok(!texts(mesh.node("a")).includes("c during partition"), "sides really diverged");

      mesh.heal();
      await mesh.settle("healed mesh to converge");

      // No crash, no silent loss: same set everywhere, contiguous seqs,
      // equal heads, both sides' turns present on every node.
      assertSameEventSet(mesh.nodes);
      const heads = mesh.nodes.map((node) => node.head());
      assert.ok(heads.every((head) => head === heads[0]), `heads equal after heal: ${heads.join("/")}`);
      for (const node of mesh.nodes) {
        for (const side of ["a", "b", "c", "d"]) {
          assert.ok(
            texts(node).includes(`${side} during partition`),
            `${node.name} kept ${side}'s partition turn`,
          );
          assert.ok(texts(node).includes(`${side} answered alone`), `${node.name} kept ${side}'s reply`);
        }
        assert.deepEqual(node.errors, [], `${node.name} saw no sync errors on heal`);
      }
      const reported = mesh.nodes.reduce((sum, node) => sum + node.conflicts.length, 0);
      assert.ok(reported > 0, "the divergence was reported, not silently absorbed");

      // And the chain still works afterwards: a fresh turn reaches everyone.
      mesh.node("a").turn("after the heal", "back together");
      await mesh.settle("post-heal turn to reach everyone");
      assertSameEventSet(mesh.nodes);
      for (const node of mesh.nodes) {
        assert.ok(texts(node).includes("back together"), `${node.name} holds the post-heal turn`);
      }
    });
  },
);

it(
  "a device removed while away still syncs on return and rejoins the roster by announcing",
  { timeout: 60_000 },
  async () => {
    // `node_remove` is a roster tombstone, not a revocation: a removed
    // device that comes back catches up, tombstone included, and its next
    // announcement puts it back in the roster ("a live device is not a
    // ghost"). Revocation (`node_revoke`, per-device credentials) is the
    // lockout, covered by the next test. This one proves removal mid-sync
    // neither crashes nor silently drops the returning device's chain.
    await withMesh(["a", "b", "c"], async (mesh) => {
      const [a, b, c] = [mesh.node("a"), mesh.node("b"), mesh.node("c")];
      mesh.linkAll();
      for (const node of mesh.nodes) {
        node.announce();
        await mesh.settle(`${node.name} announcement to reach everyone`);
      }
      assert.deepEqual(rosterNames(a), ["a", "b", "c"]);

      // C goes away; the chain moves on without it and A removes it.
      mesh.unlink("c", "a");
      mesh.unlink("c", "b");
      for (let i = 0; i < 250; i += 1) a.append("message", { session: "sim", text: `while c was away ${String(i)}` });
      const removed = removeNode(a.store, SIM_CHAIN, "a", "c");
      assert.equal(removed.ok, true);
      await mesh.settle("a-b to settle with the tombstone");
      assert.deepEqual(rosterNames(a), ["a", "b"], "c is out of a's roster");
      assert.deepEqual(rosterNames(b), ["a", "b"], "the tombstone replicated to b");
      assert.deepEqual(rosterNames(c), ["a", "b", "c"], "c has not heard yet");

      // C returns mid-backlog: the first link dies part-way through catch-up.
      mesh.link("c", "a", { cutAfterEvents: 100, cutAt: "c" });
      await mesh.settle("c's interrupted catch-up to stop");
      assert.ok(c.head() > 0 && c.head() < a.head(), `c caught up part-way (head ${String(c.head())} of ${String(a.head())})`);

      // The next link finishes it, tombstone and all. No lockout, no loss.
      mesh.link("c", "a");
      mesh.link("c", "b");
      await mesh.settle("c to finish catching up");
      assertExactConvergence(mesh.nodes);
      assert.deepEqual(rosterNames(c), ["a", "b"], "c folded its own removal");
      assert.deepEqual(c.errors, [], "returning after removal is not a sync error");

      // It can still write, and announcing puts it back in everyone's roster.
      c.turn("c is back", "welcome back c");
      await mesh.settle("c's turn to reach everyone");
      assert.ok(texts(a).includes("c is back"), "a holds c's post-removal turn");
      c.announce();
      await mesh.settle("c's announcement to reach everyone");
      for (const node of mesh.nodes) {
        assert.deepEqual(rosterNames(node), ["a", "b", "c"], `${node.name} sees c again`);
      }
      assertExactConvergence(mesh.nodes);
    });
  },
);

it(
  "a device revoked while away cannot write back in, and announcing does not revive it",
  { timeout: 60_000 },
  async () => {
    // Round 7 integration of batches A+D: revocation is a chain event, so
    // the mesh (real ChainNodeStore) must refuse the revoked node's
    // post-revocation events even though the simulated link itself has no
    // handshake to refuse. The hello refusal is covered by the invite
    // socket tests; this proves the store-level lockout mid-sync.
    await withMesh(["a", "b", "c"], async (mesh) => {
      const [a, b, c] = [mesh.node("a"), mesh.node("b"), mesh.node("c")];
      mesh.linkAll();
      for (const node of mesh.nodes) {
        node.announce();
        await mesh.settle(`${node.name} announcement to reach everyone`);
      }
      assert.deepEqual(rosterNames(a), ["a", "b", "c"]);

      mesh.unlink("c", "a");
      mesh.unlink("c", "b");
      const revoked = revokeNode(a.store, SIM_CHAIN, "a", "c");
      assert.equal(revoked.ok, true);
      await mesh.settle("revocation to reach b");
      assert.deepEqual(rosterNames(a), ["a", "b"]);
      assert.deepEqual(rosterNames(b), ["a", "b"]);

      // C, not having heard, writes while away.
      c.turn("c writes after revocation", "should not land");

      // C returns: its post-revocation events are refused by both peers.
      mesh.link("c", "a");
      mesh.link("c", "b");
      await mesh.settle("c's refused return to settle");
      assert.ok(!texts(a).includes("c writes after revocation"), "a refused c's post-revocation turn");
      assert.ok(!texts(b).includes("c writes after revocation"), "b refused c's post-revocation turn");
      assert.deepEqual(rosterNames(a), ["a", "b"], "c stays out of a's roster");

      // Announcing does not revive a revoked id (unlike node_remove).
      c.announce();
      await mesh.settle("c's announcement attempt to settle");
      assert.deepEqual(rosterNames(a), ["a", "b"], "announcement does not revive a revoked device");
      assert.deepEqual(rosterNames(b), ["a", "b"]);
    });
  },
);

it(
  "peer-token rotation: the old token is refused, the new one handshakes",
  { timeout: 60_000 },
  async () => {
    // Legacy shared-token rotation: a device still presenting the old token
    // must get nothing — no hello, no events. (Per-device revocation is the
    // modern path, tested above; this pins the migration-era fallback.)
    const probe = async (port: number, token: string): Promise<{ code: number; messages: string[] }> =>
      new Promise((resolve, reject) => {
        const messages: string[] = [];
        const socket = new WebSocket(`ws://127.0.0.1:${String(port)}/peer`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const timer = setTimeout(() => {
          socket.terminate();
          reject(new Error("peer probe timed out"));
        }, 10_000);
        socket.on("message", (data: Buffer) => {
          messages.push(data.toString("utf8"));
          // The hello is the whole answer we need; close cleanly.
          socket.close(1000, "probe done");
        });
        socket.on("close", (code: number) => {
          clearTimeout(timer);
          resolve({ code, messages });
        });
        socket.on("error", () => {
          // A refused upgrade surfaces as an error before close; the close
          // code is the assertion, so only the timer may reject.
        });
      });

    const before = await startPeerServer({
      node: "a",
      chain: SIM_CHAIN,
      token: "old-token",
      host: "127.0.0.1",
      port: 0,
      getHaveSeq: () => 42,
    });
    try {
      const wrong = await probe(before.port, "not-the-token");
      assert.equal(wrong.code, 4401, "a wrong token is refused as unauthorized");
      assert.deepEqual(wrong.messages, [], "no frame leaves before the token checks out");
      const right = await probe(before.port, "old-token");
      assert.equal(right.messages.length, 1, "the right token gets the hello");
      const hello = JSON.parse(right.messages[0] ?? "{}") as { t?: unknown; haveSeq?: unknown };
      assert.equal(hello.t, "hello");
      assert.equal(hello.haveSeq, 42);
    } finally {
      await before.close();
    }

    // Rotation: the same device, now expecting the new token. The old
    // credential is dead even though it worked a moment ago.
    const after = await startPeerServer({
      node: "a",
      chain: SIM_CHAIN,
      token: "rotated-token",
      host: "127.0.0.1",
      port: 0,
      getHaveSeq: () => 42,
    });
    try {
      const stale = await probe(after.port, "old-token");
      assert.equal(stale.code, 4401, "the pre-rotation token no longer opens the peer link");
      assert.deepEqual(stale.messages, [], "and still receives nothing");
      const fresh = await probe(after.port, "rotated-token");
      assert.equal(fresh.messages.length, 1, "the rotated token handshakes");
    } finally {
      await after.close();
    }
  },
);

it(
  "version skew: unknown event types and unknown fields survive older nodes and re-sync",
  { timeout: 60_000 },
  async () => {
    await withMesh(["a", "b", "c"], async (mesh) => {
      const [a, b, c] = [mesh.node("a"), mesh.node("b"), mesh.node("c")];
      mesh.link("a", "b");
      a.announce();
      await mesh.settle("a-b to converge");

      // A newer build writes an event type this build has never seen, with
      // fields inside the payload and on the envelope that this build does
      // not know. The chain is the record: an older node must store and
      // forward it verbatim, and its folds must skip it, not crash.
      const future = a.append(
        "future_widget",
        { session: "sim", widget: { kind: "hologram", layers: [1, 2, 3] }, futureFlag: true },
        { extra: { origin: "future-build", sig: "deadbeef" } },
      );
      a.append("message", { session: "sim", text: "with a future field", mood: "optimistic" });
      await mesh.settle("future events to reach b");

      const onB = b.events().find((event) => event.id === future.id);
      assert.ok(onB !== undefined, "b stored the unknown event type");
      assert.equal(onB.type, "future_widget");
      assert.deepEqual(onB.data, {
        session: "sim",
        widget: { kind: "hologram", layers: [1, 2, 3] },
        futureFlag: true,
      });
      const envelope = onB as unknown as Record<string, unknown>;
      assert.equal(envelope["origin"], "future-build", "unknown envelope field preserved on b");
      assert.equal(envelope["sig"], "deadbeef", "unknown envelope field preserved on b");
      assert.deepEqual(b.errors, [], "an unknown type is not a sync error");

      // Folds skip what they do not recognise.
      assert.deepEqual(rosterNames(b), ["a"]);
      assert.ok(readSessions(b.events() as unknown as ProtocolEvent[]) !== null);

      // Re-sync through the older node: c only ever talks to b, and must
      // still receive the future event whole, envelope included.
      mesh.link("b", "c");
      await mesh.settle("c to catch up through b");
      const onC = c.events().find((event) => event.id === future.id);
      assert.ok(onC !== undefined, "c received the unknown event through b");
      assert.deepEqual(onC.data, onB.data);
      const cEnvelope = onC as unknown as Record<string, unknown>;
      assert.equal(cEnvelope["origin"], "future-build", "unknown field survived re-sync");
      assert.equal(cEnvelope["sig"], "deadbeef", "unknown field survived re-sync");

      // And ordinary life continues on top of the skewed chain.
      c.turn("c after the future", "still works");
      mesh.link("a", "c");
      await mesh.settle("full mesh to settle after skew");
      assertExactConvergence(mesh.nodes);
    });
  },
);

it(
  "long offline catch-up with attachments and blobs, interrupted once, resumes whole",
  { timeout: 60_000 },
  async () => {
    await withMesh(["a", "b", "d"], async (mesh) => {
      const [a, b, d] = [mesh.node("a"), mesh.node("b"), mesh.node("d")];
      mesh.link("a", "b");
      a.announce();
      await mesh.settle("a-b to converge; d stays offline");

      // While d is offline the chain grows: hundreds of messages, a message
      // carrying attachments, and a binary file travelling as blob chunks
      // with a workspace put pointing at them (the daemon's publish shape).
      for (let i = 0; i < 300; i += 1) {
        a.append("message", { session: "sim", text: `offline backlog ${String(i)}` });
      }
      const photo = Buffer.from("not really a png, but bytes are bytes").toString("base64");
      a.append("message", {
        session: "sim",
        text: "see attached",
        attachments: [{ name: "notes.txt", content: "attachment body that must survive" }],
        images: [{ mime: "image/png", data: photo }],
      });
      // Sized to stay a multi-chunk blob without filling a small tmpfs:
      // the simulation root lives under os.tmpdir() like every harness here.
      const blob = Buffer.alloc(200_000);
      for (let i = 0; i < blob.length; i += 1) blob[i] = (i * 31 + 7) % 251;
      const blobHash = hashBuffer(blob);
      await writeFile(join(a.workspace, "big.bin"), blob);
      for (const part of blobChunks(blob, 64 * 1024)) {
        a.append("blob", { hash: blobHash, path: "big.bin", ...part });
      }
      a.append("workspace", { op: "put", path: "big.bin", blobHash, bytes: blob.length });
      await mesh.settle("a-b to converge on the backlog");
      assertExactConvergence([a, b]);
      assert.equal(d.head(), 0, "d saw none of it while offline");

      // First reconnect dies mid-catch-up: partial chain, no file yet.
      mesh.link("d", "b", { cutAfterEvents: 120, cutAt: "d" });
      await mesh.settle("d's interrupted catch-up to stop");
      assert.ok(
        d.head() > 0 && d.head() < a.head(),
        `d caught up part-way (head ${String(d.head())} of ${String(a.head())})`,
      );
      await assert.rejects(
        stat(join(d.workspace, "big.bin")),
        "an incomplete blob set never becomes a file",
      );

      // Second reconnect resumes from where it stopped and finishes whole:
      // every event exactly once, contiguous, attachment and blob intact.
      mesh.link("d", "b");
      await mesh.settle("d to finish catching up through b");
      assert.deepEqual(d.errors, [], "interrupted catch-up is not a sync error");
      assertExactConvergence(mesh.nodes);
      const landed = await readFile(join(d.workspace, "big.bin"));
      assert.equal(landed.length, blob.length);
      assert.equal(hashBuffer(landed), blobHash, "blob integrity verified after resume");
      const attached = d
        .events()
        .find((event) => (event.data as { text?: unknown } | null)?.text === "see attached");
      assert.ok(attached !== undefined, "the attachment message reached d");
      assert.deepEqual((attached.data as { attachments?: unknown }).attachments, [
        { name: "notes.txt", content: "attachment body that must survive" },
      ]);
      assert.deepEqual((attached.data as { images?: unknown }).images, [
        { mime: "image/png", data: photo },
      ]);
    });
  },
);
