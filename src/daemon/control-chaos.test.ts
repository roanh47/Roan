/**
 * Chaos on the control socket: hostile frames must never kill the daemon.
 *
 * `null` JSON used to throw on `frame["t"]` inside the ws message handler,
 * and a handler that threw or rejected escaped the same way — one broken
 * app window (or anything that can reach the socket) took the whole daemon
 * down. Every frame below is followed by a good one, and the good one must
 * still be answered.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket } from "ws";

import { EventStore } from "../chain/store.js";
import { startControlServer, type ControlServer } from "./control.js";

const CONTROL_TOKEN = "chaos-control-token";

interface Harness {
  server: ControlServer;
  socket: WebSocket;
  frames: Record<string, unknown>[];
  messages: string[];
  logs: string[];
  waitFor(predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>;
}

async function harness(options?: {
  store?: EventStore | null;
  onRequest?: (kind: string, data: Record<string, unknown>, reply: (value: unknown) => void) => void;
  onMessage?: (text: string) => void;
}): Promise<Harness> {
  const frames: Record<string, unknown>[] = [];
  const messages: string[] = [];
  const logs: string[] = [];
  const store = options?.store ?? null;
  const server = await startControlServer({
    port: 0,
    controlToken: CONTROL_TOKEN,
    store: () => store,
    state: () =>
      ({
        daemon: "test",
        onboarding: store === null,
        chain: store === null ? null : "chaos",
        node: "n",
        head: store === null ? 0 : store.head("chaos"),
        sessions: [],
        peers: [],
        invite: "",
        model: "",
        provider: null,
        logPort: 0,
        version: "test",
      }) as never,
    onMessage: (text) => {
      messages.push(text);
      options?.onMessage?.(text);
    },
    onRequest:
      options?.onRequest ??
      ((_kind, _data, reply) => {
        reply({ ok: true });
      }),
    onCreate: () => Promise.resolve({ t: "chain", chain: "c", node: "n" } as never),
    onJoin: () => Promise.resolve({ t: "chain", chain: "c", node: "n" } as never),
    log: (message) => logs.push(message),
  });
  const socket = new WebSocket(`ws://127.0.0.1:${String(server.port)}/ws`, [
    "roan-control",
    CONTROL_TOKEN,
  ]);
  socket.on("message", (raw) => {
    frames.push(JSON.parse(String(raw)) as Record<string, unknown>);
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  const waitFor = async (
    predicate: (frame: Record<string, unknown>) => boolean,
  ): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const found = frames.find(predicate);
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error("timed out waiting for a frame");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  return { server, socket, frames, messages, logs, waitFor };
}

async function close(h: Harness): Promise<void> {
  h.socket.close();
  await h.server.close();
}

test("null, array and scalar frames do not kill the socket or the daemon", async () => {
  const h = await harness();
  try {
    for (const raw of ["null", "[]", "42", '"hello"', "true", "{not json", "{}", '{"t":42}', '{"t":null}']) {
      h.socket.send(raw);
    }
    h.socket.send(JSON.stringify({ t: "state" }));
    const state = await h.waitFor((frame) => frame["t"] === "state");
    assert.equal(state["t"], "state");
    assert.equal(h.socket.readyState, WebSocket.OPEN);
  } finally {
    await close(h);
  }
});

test("a throwing message handler is answered, not fatal", async () => {
  const h = await harness({
    onMessage: () => {
      throw new Error("disk full while appending");
    },
  });
  try {
    h.socket.send(
      JSON.stringify({ t: "append", event: { id: "e1", data: { text: "hello" } } }),
    );
    const error = await h.waitFor((frame) => frame["t"] === "control_error");
    assert.match(String(error["message"]), /still running/);
    h.socket.send(JSON.stringify({ t: "state" }));
    await h.waitFor((frame) => frame["t"] === "state");
  } finally {
    await close(h);
  }
});

test("a rejecting request handler answers with an error reply", async () => {
  const h = await harness({
    onRequest: (kind, _data, reply) => {
      if (kind === "explode") throw new Error("sync boom");
      if (kind === "explode_async") {
        // The real handler is async; its rejection must not be unhandled.
        return Promise.reject(new Error("async boom")) as never;
      }
      reply({ ok: true });
    },
  });
  try {
    h.socket.send(JSON.stringify({ t: "explode", req: "r1" }));
    const first = await h.waitFor((frame) => frame["t"] === "reply" && frame["id"] === "r1");
    assert.match(JSON.stringify(first["data"]), /sync boom/);
    h.socket.send(JSON.stringify({ t: "explode_async", req: "r2" }));
    const second = await h.waitFor((frame) => frame["t"] === "reply" && frame["id"] === "r2");
    assert.match(JSON.stringify(second["data"]), /async boom/);
    h.socket.send(JSON.stringify({ t: "fine", req: "r3" }));
    const third = await h.waitFor((frame) => frame["t"] === "reply" && frame["id"] === "r3");
    assert.deepEqual(third["data"], { ok: true });
  } finally {
    await close(h);
  }
});

test("an oversized message is refused by name and nothing is appended", async () => {
  const h = await harness();
  try {
    h.socket.send(
      JSON.stringify({
        t: "append",
        event: { id: "big", data: { text: "x".repeat(1_000_001) } },
      }),
    );
    const error = await h.waitFor((frame) => frame["t"] === "control_error");
    assert.match(String(error["message"]), /too large/);
    assert.deepEqual(h.messages, []);
    h.socket.send(
      JSON.stringify({ t: "append", event: { id: "ok", data: { text: "small" } } }),
    );
    await h.waitFor(() => h.messages.length === 1);
    assert.deepEqual(h.messages, ["small"]);
  } finally {
    await close(h);
  }
});

test("the greet backlog is split by bytes, not only by count", async () => {
  const store = EventStore.open(":memory:");
  const blob = "y".repeat(400_000);
  for (let i = 1; i <= 6; i += 1) {
    store.append("chaos", { id: `e${String(i)}`, node: "n", type: "message", data: { blob } });
  }
  const h = await harness({ store });
  try {
    const deadline = Date.now() + 5_000;
    let seen = 0;
    while (Date.now() < deadline) {
      seen = h.frames
        .filter((frame) => frame["t"] === "events")
        .reduce((sum, frame) => sum + (frame["events"] as unknown[]).length, 0);
      if (seen >= 6) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(seen, 6, "every event still arrives");
    const batches = h.frames.filter((frame) => frame["t"] === "events");
    assert.ok(batches.length >= 3, `expected byte-split frames, got ${String(batches.length)}`);
    for (const batch of batches) {
      assert.ok(
        JSON.stringify(batch).length < 1_300_000,
        "no greet frame carries the whole backlog",
      );
    }
  } finally {
    await close(h);
    store.close();
  }
});

test("replayed and duplicate frames are each handled once per send, never wedging", async () => {
  const h = await harness();
  try {
    const frame = JSON.stringify({ t: "state" });
    for (let i = 0; i < 50; i += 1) h.socket.send(frame);
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if (h.frames.filter((entry) => entry["t"] === "state").length >= 50) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(h.frames.filter((entry) => entry["t"] === "state").length >= 50);
    assert.equal(h.socket.readyState, WebSocket.OPEN);
  } finally {
    await close(h);
  }
});
