/**
 * Two real daemons, two temp homes, one port each.
 *
 * Node A creates a chain and has one event in it. Node B is started empty and
 * joins A with the invite code from `create_chain`. The only thing asserted is
 * what a user can observe through the control socket: after replication both
 * daemons report the same chain head, and that head is the event A seeded.
 *
 * This drives the shipped daemon entry point as a child process, not an
 * in-process harness: the control server (with the peer protocol mounted on
 * `/peer` of the same port) and the SQLite file are all the real ones.
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { EventStore } from "../../src/chain/store.ts";
import { decodeJoinCode, encodeJoinCode } from "../../src/daemon/control-protocol.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TSX_CLI = join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const CHAIN_EVENT_TYPE = "message" as const;

/** Every wait in this file has a deadline; no test hangs forever. */
const START_TIMEOUT_MS = 20_000;
const REPLY_TIMEOUT_MS = 10_000;
const REPLICATION_TIMEOUT_MS = 20_000;

type ControlFrame = Record<string, unknown>;

function isRecord(value: unknown): value is ControlFrame {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function frameType(frame: ControlFrame): string {
  return typeof frame["t"] === "string" ? frame["t"] : "";
}

/** Ask the OS for a port that is free right now, then close the probe socket. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (typeof address !== "object" || address === null) {
        probe.close();
        reject(new Error("could not read the port the OS assigned"));
        return;
      }
      const { port } = address;
      probe.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

interface Daemon {
  readonly child: ChildProcessByStdio<null, Readable, Readable>;
  readonly home: string;
  readonly controlPort: number;
  /** Everything the daemon wrote to stderr, for failure messages. */
  stderr(): string;
  /** Resolves on a stderr line matching `pattern`; rejects on timeout or exit. */
  waitForStderr(pattern: RegExp, timeoutMs: number): Promise<RegExpMatchArray>;
  stop(): Promise<void>;
}

function startDaemon(home: string, controlPort: number): Daemon {
  const child = spawn(process.execPath, [TSX_CLI, "src/daemon/main.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ROAN_HOME: home,
      ROAN_PORT: String(controlPort),
      // One port serves the UI, /ws and /peer. Two daemons on this machine are
      // reachable only over loopback, which the daemon does not advertise by
      // itself, so the test says where it is (the same variable an operator
      // behind a proxy uses).
      ROAN_PEER_ADVERTISE: "127.0.0.1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  const waiters: {
    pattern: RegExp;
    resolve: (match: RegExpMatchArray) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }[] = [];

  const settle = (line: string): void => {
    for (const waiter of [...waiters]) {
      const match = line.match(waiter.pattern);
      if (match === null) continue;
      clearTimeout(waiter.timer);
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve(match);
    }
  };

  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
    for (const line of stderr.split("\n")) settle(line);
  });

  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(
          new Error(
            `daemon in ${home} exited before matching ${waiter.pattern}; stderr:\n${stderr}`,
          ),
        );
      }
      resolve();
    });
  });

  return {
    child,
    home,
    controlPort,
    stderr: () => stderr,
    waitForStderr(pattern, timeoutMs) {
      return new Promise((resolve, reject) => {
        const already = stderr.match(pattern);
        if (already !== null) {
          resolve(already);
          return;
        }
        if (child.exitCode !== null) {
          reject(new Error(`daemon in ${home} already exited; stderr:\n${stderr}`));
          return;
        }
        const timer = setTimeout(() => {
          const index = waiters.findIndex((waiter) => waiter.timer === timer);
          if (index >= 0) waiters.splice(index, 1);
          reject(
            new Error(
              `daemon in ${home} did not print ${pattern} within ${timeoutMs}ms; stderr:\n${stderr}`,
            ),
          );
        }, timeoutMs);
        waiters.push({ pattern, resolve, reject, timer });
      });
    },
    async stop() {
      if (child.exitCode !== null) {
        await exited;
        return;
      }
      child.kill("SIGTERM");
      const killTimer = setTimeout(() => child.kill("SIGKILL"), 3_000);
      await exited;
      clearTimeout(killTimer);
    },
  };
}

/** Minimal client for the local control socket. One waiter at a time. */
class ControlClient {
  private readonly socket: WebSocket;
  private readonly queue: ControlFrame[] = [];
  private waiter:
    | {
        predicate: (frame: ControlFrame) => boolean;
        resolve: (frame: ControlFrame) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
      }
    | undefined;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event: MessageEvent) => {
      if (typeof event.data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!isRecord(parsed)) return;
      this.deliver(parsed);
    });
  }

  static async connect(port: number, home: string): Promise<ControlClient> {
    // A local client presents this device's control credential, read from
    // the same secrets file the CLI and SDK read.
    const token = (await readFile(join(home, "secrets", "control-token"), "utf8")).trim();
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}`, ["roan-control", token]);
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error(`control socket on port ${port} did not open within ${REPLY_TIMEOUT_MS}ms`));
      }, REPLY_TIMEOUT_MS);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve(new ControlClient(socket));
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error(`could not connect to the control socket on port ${port}`));
      });
    });
  }

  send(frame: ControlFrame): void {
    this.socket.send(JSON.stringify(frame));
  }

  /** Resolves with the first frame (past or future) that matches `predicate`. */
  next(
    predicate: (frame: ControlFrame) => boolean,
    label: string,
    timeoutMs = REPLY_TIMEOUT_MS,
  ): Promise<ControlFrame> {
    if (this.waiter !== undefined) {
      return Promise.reject(new Error(`control client already waiting for ${label}`));
    }
    const queuedIndex = this.queue.findIndex(predicate);
    if (queuedIndex >= 0) {
      const [frame] = this.queue.splice(queuedIndex, 1);
      if (frame !== undefined) return Promise.resolve(frame);
    }
    return new Promise<ControlFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = undefined;
        reject(new Error(`timed out after ${timeoutMs}ms waiting for ${label}`));
      }, timeoutMs);
      this.waiter = { predicate, resolve, reject, timer };
    });
  }

  private deliver(frame: ControlFrame): void {
    const waiter = this.waiter;
    if (waiter === undefined) {
      this.queue.push(frame);
      return;
    }
    if (!waiter.predicate(frame)) {
      this.queue.push(frame);
      return;
    }
    clearTimeout(waiter.timer);
    this.waiter = undefined;
    waiter.resolve(frame);
  }

  close(): void {
    if (this.waiter !== undefined) {
      clearTimeout(this.waiter.timer);
      this.waiter.reject(new Error("control client closed while waiting"));
      this.waiter = undefined;
    }
    this.socket.close();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestState(client: ControlClient): Promise<ControlFrame> {
  const reply = client.next((frame) => frameType(frame) === "state", "a state reply");
  client.send({ t: "state" });
  return reply;
}

function stateNumber(frame: ControlFrame, field: string): number {
  const data = frame["data"];
  if (!isRecord(data)) throw new Error(`state reply has no data object: ${JSON.stringify(frame)}`);
  const value = data[field];
  if (typeof value !== "number") {
    throw new Error(`state reply has no numeric ${field}: ${JSON.stringify(frame)}`);
  }
  return value;
}

function stateString(frame: ControlFrame, field: string): string {
  const data = frame["data"];
  if (!isRecord(data)) throw new Error(`state reply has no data object: ${JSON.stringify(frame)}`);
  const value = data[field];
  if (typeof value !== "string") {
    throw new Error(`state reply has no string ${field}: ${JSON.stringify(frame)}`);
  }
  return value;
}

/** Wait until `check` returns a value other than null, or fail with `label`. */
async function waitFor<T>(
  check: () => Promise<T | null>,
  label: string,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value !== null) return value;
    } catch (err) {
      last = err;
    }
    await sleep(100);
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}${last === null ? "" : `; last error: ${String(last)}`}`);
}

test(
  "two daemons: create, join, and converge on the same head",
  { timeout: 90_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "roan-two-daemons-"));
    const homeA = join(root, "node-a");
    const homeB = join(root, "node-b");

    const daemons: Daemon[] = [];
    const clients: ControlClient[] = [];

    t.after(async () => {
      for (const client of clients) client.close();
      for (const daemon of daemons) await daemon.stop();
      await rm(root, { recursive: true, force: true });
    });

    const controlA = await freePort();
    const controlB = await freePort();

    const a = startDaemon(homeA, controlA);
    daemons.push(a);
    await a.waitForStderr(/waiting for a chain \(port \d+/, START_TIMEOUT_MS);

    const clientA = await ControlClient.connect(controlA, homeA);
    clients.push(clientA);

    const createdReply = clientA.next(
      (frame) => frameType(frame) === "chain" || frameType(frame) === "control_error",
      "the create_chain reply",
    );
    clientA.send({ t: "create_chain" });
    const created = await createdReply;
    assert.equal(frameType(created), "chain", `create_chain failed: ${JSON.stringify(created)}`);

    const chainValue = created["chain"];
    if (typeof chainValue !== "string" || chainValue.length === 0) {
      throw new Error(`create_chain returned no chain id: ${JSON.stringify(created)}`);
    }
    const chain = chainValue;

    // Wait for the chain to settle (create seeds a session and the node
    // announcement), then append one event through the real SQLite file the
    // daemon reads. Doing it through `append` would start a model turn, and a
    // failed turn would add an error event whose timing makes the convergence
    // assertion flaky.
    let settledHead = -1;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const state = await requestState(clientA);
      const head = stateNumber(state, "head");
      if (head === settledHead) break;
      settledHead = head;
      await sleep(100);
    }
    assert.ok(settledHead >= 0, "the daemon never reported a head");
    const storeA = EventStore.open(join(homeA, "state", "chain.db"));
    try {
      storeA.append(chain, {
        id: "two-daemons-seed",
        node: "node-fixture",
        ts: Date.now(),
        type: CHAIN_EVENT_TYPE,
        data: { text: "hello from node a" },
      });
    } finally {
      storeA.close();
    }

    // The invite a user copies is the one from `state`, and it now says how far
    // the chain is: that is what a joiner shows as "syncing #n of #m".
    const inviteReply = await requestState(clientA);
    const invite = inviteReply["data"];
    if (!isRecord(invite) || typeof invite["invite"] !== "string") {
      throw new Error(`the daemon offered no invite after seeding: ${JSON.stringify(inviteReply)}`);
    }
    const code = invite["invite"];
    const headA = stateNumber(inviteReply, "head");
    assert.ok(headA >= 1, "the seeded event should be on A");

    const b = startDaemon(homeB, controlB);
    daemons.push(b);
    await b.waitForStderr(/waiting for a chain \(port \d+/, START_TIMEOUT_MS);

    const clientB = await ControlClient.connect(controlB, homeB);
    clients.push(clientB);

    const joinedReply = clientB.next(
      (frame) => frameType(frame) === "chain" || frameType(frame) === "control_error",
      "the join_chain reply",
    );
    clientB.send({ t: "join_chain", code });
    const joined = await joinedReply;
    assert.equal(frameType(joined), "chain", `join_chain failed: ${JSON.stringify(joined)}`);
    const joinedChain = joined["chain"];
    const joinedNode = joined["node"];
    if (typeof joinedChain !== "string" || typeof joinedNode !== "string") {
      throw new Error(`join_chain returned no chain/node: ${JSON.stringify(joined)}`);
    }
    assert.equal(joinedChain, chain, "the joining daemon adopted a different chain id");
    // The invite promised headA, so the joiner knows what "done" looks like
    // instead of showing an empty chain and hoping.
    assert.equal(joined["targetHead"], headA, "the join reply must carry the head the invite promised");

    const converged = await waitFor(
      async () => {
        const stateA = await requestState(clientA);
        const stateB = await requestState(clientB);
        const headNowA = stateNumber(stateA, "head");
        const headNowB = stateNumber(stateB, "head");
        if (headNowB < headA) return null;
        if (headNowB !== headNowA) return null;
        return { stateA, stateB, head: headNowA };
      },
      "both daemons to report the same non-empty head",
      REPLICATION_TIMEOUT_MS,
    );

    assert.equal(stateString(converged.stateA, "chain"), chain);
    assert.equal(stateString(converged.stateB, "chain"), chain);
    const nodeA = stateString(converged.stateA, "node");
    const nodeB = stateString(converged.stateB, "node");
    assert.equal(nodeB, joinedNode);
    assert.notEqual(nodeA, nodeB, "the two daemons must have distinct node ids");

    // Joining again must be a no-op: a second tap or a client retry may ask
    // again while the first sync is still running, and must not mint a new
    // device that the chain then has to learn about.
    const againReply = clientB.next(
      (frame) => frameType(frame) === "chain" || frameType(frame) === "control_error",
      "the repeated join_chain reply",
    );
    clientB.send({ t: "join_chain", code });
    const again = await againReply;
    assert.equal(frameType(again), "chain", `the repeated join failed: ${JSON.stringify(again)}`);
    assert.equal(again["node"], joinedNode, "joining twice must keep the same node id");
    const stateB2 = await requestState(clientB);
    assert.equal(stateString(stateB2, "node"), joinedNode);
    assert.equal(stateNumber(stateB2, "head"), converged.head);

    // The head alone could match by accident if B lost an event and both read
    // the same wrong number, so check the actual bytes on both sides.
    const finalA = EventStore.open(join(homeA, "state", "chain.db"));
    const finalB = EventStore.open(join(homeB, "state", "chain.db"));
    try {
      const eventsA = finalA.read(chain, 1, 10_000);
      const eventsB = finalB.read(chain, 1, 10_000);
      assert.equal(eventsA.length, converged.head, "A should hold every event up to the converged head");
      assert.ok(eventsB.length >= eventsA.length, "B must not be behind A");
      const idsA = eventsA.map((event) => event.id);
      const idsB = eventsB.slice(0, idsA.length).map((event) => event.id);
      assert.deepEqual(idsB, idsA, "both sides must hold the same events in the same order");
      assert.ok(idsB.includes("two-daemons-seed"), "the seeded event must have reached the joiner");
    } finally {
      finalA.close();
      finalB.close();
    }
  },
);

test(
  "a second route to the same device is coalesced, not carried twice",
  { timeout: 90_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "roan-duplicate-peer-"));
    const homeA = join(root, "node-a");
    const homeB = join(root, "node-b");
    const daemons: Daemon[] = [];
    const clients: ControlClient[] = [];

    t.after(async () => {
      for (const client of clients) client.close();
      for (const daemon of daemons) await daemon.stop();
      await rm(root, { recursive: true, force: true });
    });

    const controlA = await freePort();
    const controlB = await freePort();

    const a = startDaemon(homeA, controlA);
    daemons.push(a);
    await a.waitForStderr(/waiting for a chain \(port \d+/, START_TIMEOUT_MS);
    const clientA = await ControlClient.connect(controlA, homeA);
    clients.push(clientA);

    const createdReply = clientA.next(
      (frame) => frameType(frame) === "chain" || frameType(frame) === "control_error",
      "the create_chain reply",
    );
    clientA.send({ t: "create_chain" });
    const created = await createdReply;
    assert.equal(frameType(created), "chain", `create_chain failed: ${JSON.stringify(created)}`);
    const chain = created["chain"];
    if (typeof chain !== "string") throw new Error(`no chain: ${JSON.stringify(created)}`);

    // Let create settle, then seed one event through the real store.
    let settled = -1;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const head = stateNumber(await requestState(clientA), "head");
      if (head === settled) break;
      settled = head;
      await sleep(100);
    }
    const storeA = EventStore.open(join(homeA, "state", "chain.db"));
    try {
      storeA.append(chain, {
        id: "duplicate-peer-seed",
        node: "node-fixture",
        ts: Date.now(),
        type: CHAIN_EVENT_TYPE,
        data: { text: "one event to sync" },
      });
    } finally {
      storeA.close();
    }

    const inviteReply = await requestState(clientA);
    const data = inviteReply["data"];
    if (!isRecord(data) || typeof data["invite"] !== "string") {
      throw new Error(`no invite: ${JSON.stringify(inviteReply)}`);
    }
    // Two spellings of the same address: a real device in this situation dials
    // both routes from its invite and ends up with two sockets to one peer.
    const original = decodeJoinCode(data["invite"]);
    const dual = encodeJoinCode({ ...original, hosts: ["127.0.0.1", "127.1"] });

    const b = startDaemon(homeB, controlB);
    daemons.push(b);
    await b.waitForStderr(/waiting for a chain \(port \d+/, START_TIMEOUT_MS);
    const clientB = await ControlClient.connect(controlB, homeB);
    clients.push(clientB);

    const joinedReply = clientB.next(
      (frame) => frameType(frame) === "chain" || frameType(frame) === "control_error",
      "the join_chain reply",
    );
    clientB.send({ t: "join_chain", code: dual });
    const joined = await joinedReply;
    assert.equal(frameType(joined), "chain", `join_chain failed: ${JSON.stringify(joined)}`);

    // The server must refuse the second route rather than carry two links.
    await a.waitForStderr(/replacing duplicate peer link/, 20_000);

    // And the one remaining link still converges.
    const converged = await waitFor(
      async () => {
        const headB = stateNumber(await requestState(clientB), "head");
        const headA = stateNumber(await requestState(clientA), "head");
        return headA === headB && headA >= 1 ? headA : null;
      },
      "the joiner to converge over the one remaining link",
      REPLICATION_TIMEOUT_MS,
    );
    assert.ok(converged >= 1, "the one remaining link must carry the chain");

    const nodeB = stateString(await requestState(clientB), "node");
    // Coalescing closes the duplicate and the survivor may re-register a
    // moment later, so the link count is a condition to wait for, not a
    // sample to take once: a single read can land in the gap (zero links)
    // even though the one remaining link then carries the chain.
    const inbound = await waitFor(
      async () => {
        const stateA = await requestState(clientA);
        const stateData = stateA["data"];
        if (!isRecord(stateData)) throw new Error("state has no data");
        const sync = stateData["sync"];
        if (!isRecord(sync)) throw new Error("state has no sync");
        const links = sync["peers"];
        const found = Array.isArray(links)
          ? links.filter(
              (entry) =>
                isRecord(entry) && entry["direction"] === "inbound" && entry["node"] === nodeB,
            )
          : [];
        return found.length === 1 ? found : null;
      },
      "exactly one inbound link from the joiner",
      REPLICATION_TIMEOUT_MS,
    );
    assert.equal(inbound.length, 1);
  },
);
