/**
 * The classmate simulation: one school day, laptop + phone, no server.
 *
 * Two fresh daemon homes run as real child processes (the shipped entry
 * point, real control sockets, real SQLite files, real peer links over
 * loopback), and the model is the stub provider — no real key anywhere.
 * The day, in order:
 *
 *   morning   the laptop creates the chain, gets the model config, answers
 *             a turn, and invites the phone; the phone joins and adopts
 *             the chain and the config (key included, rule 7).
 *   class     the laptop is off. The phone answers a turn alone, where the
 *             user typed, with the config that travelled to it.
 *   home      the laptop comes back; the chain converges exactly and both
 *             devices hold the same conversation.
 *   homework  a turn on the laptop runs a tool; the file it writes rides
 *             the chain to the phone's synced workspace.
 *   drill     a backup is taken, the chain moves on (phone off), the
 *             backup is restored, the daemon restarts into it (this test
 *             plays the supervisor the app shell normally is), and the
 *             phone rejoins the restored chain cleanly.
 *   lost      the phone is revoked while away. The laptop keeps answering;
 *             when the lost phone comes back it is refused at the peer
 *             handshake — its new turn never lands on the laptop, the
 *             laptop's new turns never reach it, and the laptop still
 *             works afterwards. Delegation rides the chain, so a device
 *             that cannot sync cannot control the other either.
 *
 * One writer at a time throughout: while one device is off or revoked the
 * other is the only writer, so this never depends on simultaneous-writer
 * conflict semantics, which remain the owner's open decision (S50).
 *
 * Honest limits: loopback is not a school network, Tailscale, NAT or a
 * real phone; those keep their own rows in docs/manager/truth.md. What
 * this proves is the whole day's route through the real daemon.
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

import { EventStore, type Event as ChainEvent } from "../../src/chain/store.js";
import { createStubProvider, type StubProvider } from "../../src/testing/stub-provider.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TSX_CLI = join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
/** A stub key: proves the config travelled, must never reach a log line. */
const STUB_KEY = "stub-key-classmate";
const WAIT_MS = 30_000;

type Frame = Record<string, unknown>;

function isRecord(value: unknown): value is Frame {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls `probe` until it returns non-null; the label names the failure. */
async function waitFor<T>(
  probe: () => Promise<T | null> | T | null,
  label: string,
  timeoutMs = WAIT_MS,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  for (;;) {
    try {
      const value = await probe();
      if (value !== null) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out after ${String(timeoutMs)}ms waiting for ${label}` +
          (lastError === null ? "" : `; last error: ${String(lastError)}`),
      );
    }
    await sleep(120);
  }
}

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
      probe.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

/** Every chain event on one device's disk, oldest first. */
function readEvents(home: string, chain: string): ChainEvent[] {
  const store = EventStore.open(join(home, "state", "chain.db"));
  try {
    return store.read(chain, 1, 100_000);
  } finally {
    store.close();
  }
}

/** The conversation as the owner reads it: user and assistant texts. */
function texts(home: string, chain: string): string[] {
  return readEvents(home, chain)
    .filter((event) => event.type === "message" || event.type === "assistant")
    .map((event) => {
      const data = event.data as { text?: unknown } | null;
      return typeof data?.text === "string" ? data.text : "";
    });
}

/**
 * One persona: a daemon home, a port, and the app side of its control
 * socket. Stopping and starting the child is the device going off and on;
 * the home (identity, chain, config) is what persists across the day.
 */
class Persona {
  child: ChildProcessByStdio<null, Readable, Readable> | null = null;
  private socket: WebSocket | null = null;
  private frames: Frame[] = [];
  private stderrText = "";
  private requests = 0;

  constructor(
    readonly name: string,
    readonly home: string,
    readonly port: number,
    /**
     * The address this persona announces, standing in for its tailnet
     * address: a distinct loopback alias per device (127.0.0.2, .3), so
     * the two daemons on this one machine still dial each other the way
     * two machines would. It must not be plain 127.0.0.1: roster seeding
     * after a restart deliberately skips that announcement ("this
     * machine, not a peer"), so two restarted daemons announcing it would
     * never redial each other and only discovery could save them.
     * Discovery is off below, so the roster path is what reconnects them,
     * as it must when the laptop opens at home.
     */
    readonly address: string,
  ) {}

  stderr(): string {
    return this.stderrText;
  }

  async start(): Promise<void> {
    assert.equal(this.child, null, `${this.name} is already running`);
    this.frames = [];
    const child = spawn(process.execPath, [TSX_CLI, "src/daemon/main.ts"], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        ROAN_HOME: this.home,
        ROAN_PORT: String(this.port),
        // The invite and the roster announcement name this persona's
        // address, the same variable an operator behind a proxy uses.
        ROAN_PEER_ADVERTISE: this.address,
        ROAN_DISCOVERY: "off",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderrText += chunk.toString("utf8");
    });
    child.stdout.on("data", (chunk: Buffer) => {
      this.stderrText += chunk.toString("utf8");
    });
    // Only this boot's line counts: the log accumulates across restarts,
    // and matching the previous boot would race the new listener.
    const bootMark = this.stderrText.length;
    await waitFor(
      () => (this.stderrText.slice(bootMark).includes("roan daemon:") ? true : null),
      `${this.name} daemon to boot; stderr so far:\n${this.stderrText}`,
    ).catch((error: unknown) => {
      throw new Error(`${String(error)}\n${this.name} stderr:\n${this.stderrText}`);
    });
    await this.connect();
  }

  private async connect(): Promise<void> {
    const token = (await readFile(join(this.home, "secrets", "control-token"), "utf8")).trim();
    const socket = new WebSocket(`ws://127.0.0.1:${String(this.port)}/ws`, [
      "roan-control",
      token,
    ]);
    this.socket = socket;
    // A socket error after open (the daemon stopping under us) must not
    // become an unhandled 'error' that kills the test process.
    socket.on("error", () => undefined);
    socket.on("message", (raw: Buffer) => {
      try {
        const parsed: unknown = JSON.parse(raw.toString("utf8"));
        if (isRecord(parsed)) this.frames.push(parsed);
      } catch {
        // A frame the test cannot read is not one it can assert on.
      }
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${this.name} control socket did not open`)),
        WAIT_MS,
      );
      socket.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once("error", (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  /** The device goes off: socket closes, daemon stops, home stays. */
  async stop(): Promise<void> {
    this.socket?.close();
    this.socket = null;
    const child = this.child;
    this.child = null;
    if (child === null || child.exitCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGTERM");
    await Promise.race([
      exited,
      sleep(5_000).then(() => {
        child.kill("SIGKILL");
        return exited;
      }),
    ]);
  }

  /** Waits for the daemon to stop itself (restore does this), supervisor-style. */
  async waitExit(label: string): Promise<void> {
    const child = this.child;
    assert.ok(child !== null, `${this.name} is not running`);
    await waitFor(
      () => (child.exitCode !== null ? true : null),
      `${this.name} to exit (${label}); stderr:\n${this.stderrText}`,
    );
    this.socket?.close();
    this.socket = null;
    this.child = null;
  }

  send(frame: Frame): void {
    assert.ok(this.socket !== null, `${this.name} socket is not connected`);
    this.socket.send(JSON.stringify(frame));
  }

  /** One request frame, one reply, exactly as the app sends them. */
  async request<T = Frame>(kind: string, data: Frame = {}): Promise<T> {
    const req = `classmate-${String(++this.requests)}`;
    this.send({ t: kind, req, ...data });
    const reply = await waitFor(
      () => this.frames.find((frame) => frame["t"] === "reply" && frame["id"] === req) ?? null,
      `${this.name} reply to ${kind}; stderr:\n${this.stderrText}`,
    );
    return reply["data"] as T;
  }

  /** Sends a frame that answers with a `chain` frame (create / join). */
  async chainFrame(frame: Frame, label: string): Promise<Frame> {
    const before = this.frames.length;
    this.send(frame);
    const reply = await waitFor(
      () =>
        this.frames
          .slice(before)
          .find((entry) => entry["t"] === "chain" || entry["t"] === "control_error") ?? null,
      `${this.name} ${label}; stderr:\n${this.stderrText}`,
    );
    assert.equal(
      reply["t"],
      "chain",
      `${this.name} ${label} failed: ${JSON.stringify(reply)}\n${this.stderrText}`,
    );
    return reply;
  }

  /** Fresh state, as the app's screens read it. */
  async state(): Promise<Frame> {
    const before = this.frames.filter((frame) => frame["t"] === "state").length;
    this.send({ t: "state" });
    await waitFor(
      () =>
        this.frames.filter((frame) => frame["t"] === "state").length > before ? true : null,
      `${this.name} state reply`,
    );
    const states = this.frames.filter((frame) => frame["t"] === "state");
    const data = states.at(-1)?.["data"];
    assert.ok(isRecord(data), `${this.name} state has no data object`);
    return data;
  }

  /** Types a message in the composer; the turn runs on this device. */
  say(text: string): void {
    this.send({
      t: "append",
      event: { id: randomUUID(), type: "message", data: { text } },
    });
  }
}

/** Waits until this device's chain holds the assistant text. */
async function waitAnswer(persona: Persona, chain: string, answer: string): Promise<void> {
  await waitFor(
    () => (texts(persona.home, chain).includes(answer) ? true : null),
    `${persona.name} to answer "${answer}"; stderr:\n${persona.stderr()}`,
  );
}

/** Waits until both devices hold the same events in the same order. */
async function waitConverged(
  a: Persona,
  b: Persona,
  chain: string,
  label: string,
): Promise<ChainEvent[]> {
  try {
    return await waitFor(() => {
      const eventsA = readEvents(a.home, chain);
      const eventsB = readEvents(b.home, chain);
      const idsA = eventsA.map((event) => event.id);
      const idsB = eventsB.map((event) => event.id);
      return idsA.length > 0 && JSON.stringify(idsA) === JSON.stringify(idsB) ? eventsA : null;
    }, `${label} (${a.name} and ${b.name} to hold the same chain)`);
  } catch (error) {
    const idsA = readEvents(a.home, chain).map((event) => event.id);
    const idsB = readEvents(b.home, chain).map((event) => event.id);
    const onlyA = idsA.filter((id) => !idsB.includes(id));
    const onlyB = idsB.filter((id) => !idsA.includes(id));
    throw new Error(
      `${String(error)}\nheads ${a.name}=${String(idsA.length)} ${b.name}=${String(idsB.length)}` +
        `\nonly on ${a.name}: ${onlyA.join(",") || "none"}` +
        `\nonly on ${b.name}: ${onlyB.join(",") || "none"}` +
        `\n${a.name} stderr tail:\n${a.stderr().slice(-2000)}` +
        `\n${b.name} stderr tail:\n${b.stderr().slice(-2000)}`,
    );
  }
}

function rosterOf(state: Frame): string[] {
  const nodes = state["nodes"];
  if (!Array.isArray(nodes)) return [];
  return nodes
    .filter(isRecord)
    .map((node) => (typeof node["node"] === "string" ? node["node"] : ""))
    .sort();
}

test(
  "classmate school day: create, pair, offline class, sync home, homework tool, backup drill, lost phone",
  { timeout: 240_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "roan-classmate-"));
    const stub: StubProvider = await createStubProvider([]);
    const laptop = new Persona("laptop", join(root, "laptop"), await freePort(), "127.0.0.2");
    const phone = new Persona("phone", join(root, "phone"), await freePort(), "127.0.0.3");
    t.after(async () => {
      await laptop.stop();
      await phone.stop();
      await stub.close();
      await rm(root, { recursive: true, force: true });
    });

    // ---- Morning: fresh laptop creates the chain and gets the model. ----
    await laptop.start();
    const created = await laptop.chainFrame({ t: "create_chain" }, "create_chain");
    const chain = created["chain"];
    assert.ok(typeof chain === "string" && chain.length > 0, "create_chain returned no chain");
    const saved = await laptop.request<{ ok?: boolean; keySet?: boolean }>("settings_save", {
      provider: "lmstudio",
      model: "stub-model",
      baseUrl: stub.baseUrl,
      apiKey: STUB_KEY,
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.keySet, true);

    stub.enqueue({ chunks: [{ content: "morning answer: bring the maths book" }] });
    laptop.say("what do I need today?");
    await waitAnswer(laptop, chain, "morning answer: bring the maths book");

    // ---- Pairing: the phone joins by invite and adopts everything. ----
    const minted = await laptop.request<{ ok?: boolean; invite?: string; error?: string }>(
      "invite_create",
    );
    assert.equal(minted.ok, true, minted.error ?? "invite_create failed");
    assert.ok(typeof minted.invite === "string" && minted.invite.length > 0);

    await phone.start();
    const joined = await phone.chainFrame(
      { t: "join_chain", code: minted.invite },
      "join_chain",
    );
    assert.equal(joined["chain"], chain, "the phone adopted a different chain");
    const phoneNode = joined["node"];
    assert.ok(typeof phoneNode === "string" && phoneNode.length > 0, "join returned no node");

    await waitConverged(laptop, phone, chain, "pairing sync");
    assert.ok(
      texts(phone.home, chain).includes("morning answer: bring the maths book"),
      "the phone holds the laptop's morning conversation",
    );
    const laptopNode = (await laptop.state())["node"];
    assert.ok(typeof laptopNode === "string");
    assert.notEqual(laptopNode, phoneNode, "the two devices must have distinct node ids");
    // The joiner's roster announcement is its own event and can land a
    // beat after the chains first match, so the roster is waited for.
    for (const persona of [laptop, phone]) {
      await waitFor(async () => {
        const roster = rosterOf(await persona.state());
        return JSON.stringify(roster) === JSON.stringify([laptopNode, phoneNode].sort())
          ? true
          : null;
      }, `${persona.name} roster to hold both devices`);
    }

    // The config travelled, key included (rule 7): the phone was never
    // given the model, yet its config file names the stub endpoint. The
    // key itself is compared, never printed.
    await waitFor(async () => {
      const config: unknown = JSON.parse(
        await readFile(join(phone.home, "config.json"), "utf8"),
      );
      if (!isRecord(config)) return null;
      return config["baseUrl"] === stub.baseUrl && config["apiKey"] === STUB_KEY ? true : null;
    }, "the model config to travel to the phone");

    // ---- Class: laptop off, phone answers alone where the user typed. ----
    await laptop.stop();
    stub.enqueue({ chunks: [{ content: "class answer: photosynthesis notes saved" }] });
    phone.say("summarise photosynthesis for my notes");
    await waitAnswer(phone, chain, "class answer: photosynthesis notes saved");
    const classTurn = readEvents(phone.home, chain).filter(
      (event) =>
        (event.data as { text?: unknown } | null)?.text ===
        "class answer: photosynthesis notes saved",
    );
    assert.equal(classTurn[0]?.node, phoneNode, "the class turn ran on the phone, not forwarded");

    // ---- Home: laptop back on, the chain converges, same conversation. ----
    await laptop.start();
    await waitConverged(laptop, phone, chain, "sync at home");
    for (const persona of [laptop, phone]) {
      const conversation = texts(persona.home, chain);
      assert.ok(
        conversation.includes("morning answer: bring the maths book"),
        `${persona.name} holds the morning turn after sync`,
      );
      assert.ok(
        conversation.includes("summarise photosynthesis for my notes"),
        `${persona.name} holds the class question after sync`,
      );
      assert.ok(
        conversation.includes("class answer: photosynthesis notes saved"),
        `${persona.name} holds the class answer after sync`,
      );
    }

    // ---- Homework: a tool turn on the laptop, file rides to the phone. ----
    stub.enqueue({
      chunks: [
        {
          id: "call-write-homework",
          name: "write_file",
          arguments: JSON.stringify({
            path: "homework.txt",
            content: "photosynthesis: light in, sugar out\n",
          }),
        },
      ],
    });
    stub.enqueue({ chunks: [{ content: "homework written to homework.txt" }] });
    laptop.say("write my homework notes to a file");
    await waitAnswer(laptop, chain, "homework written to homework.txt");
    assert.equal(
      await readFile(join(laptop.home, "synced-workspace", "homework.txt"), "utf8"),
      "photosynthesis: light in, sugar out\n",
      "the tool ran on the laptop's disk",
    );
    await waitConverged(laptop, phone, chain, "homework sync");
    assert.ok(
      readEvents(phone.home, chain).some((event) => event.type === "tool_result"),
      "the phone holds the homework tool result",
    );
    await waitFor(async () => {
      const landed = await readFile(
        join(phone.home, "synced-workspace", "homework.txt"),
        "utf8",
      ).catch(() => null);
      return landed === "photosynthesis: light in, sugar out\n" ? true : null;
    }, "homework.txt to ride the chain into the phone's synced workspace");

    // ---- Backup drill: back up, move on alone, restore, rejoin. ----
    const made = await laptop.request<{
      ok?: boolean;
      path?: string;
      count?: number;
      error?: string;
    }>("backup_now");
    assert.equal(made.ok, true, made.error ?? "backup_now failed");
    assert.ok(typeof made.path === "string" && existsSync(made.path), "backup bundle exists");
    assert.ok(typeof made.count === "number" && made.count > 0, "backup counted its events");

    // The phone is off while the chain moves past the backup, so the
    // restore below is the only writer's move — no branch to reconcile.
    await phone.stop();
    stub.enqueue({ chunks: [{ content: "after the backup: this gets restored away" }] });
    laptop.say("one more thing after the backup");
    await waitAnswer(laptop, chain, "after the backup: this gets restored away");

    const restored = await laptop.request<{
      ok?: boolean;
      imported?: number;
      parkedBackup?: string | null;
      error?: string;
    }>("restore_backup", { path: made.path, confirm: true });
    assert.equal(restored.ok, true, restored.error ?? "restore_backup failed");
    assert.equal(restored.imported, made.count, "restore imported exactly the backup");
    assert.ok(
      typeof restored.parkedBackup === "string" && existsSync(restored.parkedBackup),
      "the pre-restore chain was parked aside, not deleted",
    );
    // The daemon stops itself into the restored chain; the app shell (here,
    // the test) is the supervisor that starts it again.
    await laptop.waitExit("restore restart");
    await laptop.start();
    assert.equal((await laptop.state())["chain"], chain, "laptop restarted into the same chain");
    assert.ok(
      !texts(laptop.home, chain).includes("after the backup: this gets restored away"),
      "the restored chain no longer holds the post-backup turn",
    );
    assert.ok(
      texts(laptop.home, chain).includes("homework written to homework.txt"),
      "the restored chain still holds everything up to the backup",
    );

    await phone.start();
    await waitConverged(laptop, phone, chain, "phone rejoins the restored chain");
    stub.enqueue({ chunks: [{ content: "back from the restore, both devices fine" }] });
    laptop.say("are we back?");
    await waitAnswer(laptop, chain, "back from the restore, both devices fine");
    await waitConverged(laptop, phone, chain, "post-restore turn sync");
    assert.ok(
      texts(phone.home, chain).includes("back from the restore, both devices fine"),
      "the phone received the post-restore turn",
    );

    // ---- Lost phone: revoke while away, laptop keeps working. ----
    await phone.stop();
    const kicked = await laptop.request<{ ok?: boolean; node?: string; error?: string }>(
      "node_revoke",
      { node: phoneNode },
    );
    assert.equal(kicked.ok, true, kicked.error ?? "node_revoke failed");
    assert.equal(kicked.node, phoneNode);
    const laptopState = await laptop.state();
    assert.deepEqual(rosterOf(laptopState), [laptopNode], "the phone is out of the roster");
    const revokedNodes = laptopState["revokedNodes"];
    assert.ok(
      Array.isArray(revokedNodes) &&
        revokedNodes.some((entry) => isRecord(entry) && entry["node"] === phoneNode),
      "state names the revoked phone",
    );

    stub.enqueue({ chunks: [{ content: "laptop answer: phone is lost, I still work" }] });
    laptop.say("the phone is lost, can you still answer?");
    await waitAnswer(laptop, chain, "laptop answer: phone is lost, I still work");

    // The lost phone comes back online and even runs a local turn. It is
    // refused at the peer handshake: nothing it writes lands on the
    // laptop, and nothing the laptop wrote since reaches it.
    await phone.start();
    stub.enqueue({ chunks: [{ content: "lost phone answer: should stay on the phone" }] });
    phone.say("whoever found this phone asks something");
    await waitAnswer(phone, chain, "lost phone answer: should stay on the phone");
    await waitFor(
      () =>
        (/refused .*: this device was revoked from the chain/.test(laptop.stderr())
          ? true
          : null),
      `the laptop to refuse the revoked phone; stderr:\n${laptop.stderr()}`,
    );
    // Give any wrongly-accepted sync a chance to land before asserting.
    await sleep(1_500);
    assert.ok(
      !texts(laptop.home, chain).includes("whoever found this phone asks something"),
      "the revoked phone's turn never landed on the laptop",
    );
    assert.ok(
      !texts(phone.home, chain).includes("laptop answer: phone is lost, I still work"),
      "the laptop's post-revocation turn never reached the lost phone" +
        `\nlaptop stderr tail:\n${laptop.stderr().slice(-3000)}` +
        `\nphone stderr tail:\n${phone.stderr().slice(-3000)}`,
    );

    // And the remaining device is unaffected by the knock.
    stub.enqueue({ chunks: [{ content: "laptop answer: still fine after the knock" }] });
    laptop.say("still there?");
    await waitAnswer(laptop, chain, "laptop answer: still fine after the knock");
    await sleep(1_000);
    assert.ok(
      !texts(phone.home, chain).includes("laptop answer: still fine after the knock"),
      "the revoked phone stays locked out",
    );

    // A restart must not resurrect the link either: roster seeding folds
    // the revocation, so the laptop does not dial the lost phone from its
    // old announcement and push it the chain.
    await laptop.stop();
    await laptop.start();
    stub.enqueue({ chunks: [{ content: "laptop answer: restarted, still locked out" }] });
    laptop.say("and after a restart?");
    await waitAnswer(laptop, chain, "laptop answer: restarted, still locked out");
    await sleep(1_500);
    assert.ok(
      !texts(phone.home, chain).includes("laptop answer: restarted, still locked out"),
      "the revoked phone stays locked out across a laptop restart",
    );
    assert.ok(
      !texts(laptop.home, chain).includes("whoever found this phone asks something"),
      "the revoked phone's turn still never landed",
    );

    // The stub key travelled in the chain by design; it must never have
    // reached either daemon's log.
    assert.ok(!laptop.stderr().includes(STUB_KEY), "key absent from the laptop log");
    assert.ok(!phone.stderr().includes(STUB_KEY), "key absent from the phone log");
  },
);
