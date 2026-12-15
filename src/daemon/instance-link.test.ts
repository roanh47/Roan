import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { WebSocket } from "ws";
import { startControlServer, type ControlServer } from "./control.js";

const home = mkdtempSync(path.join(tmpdir(), "roan-instance-link-"));
after(() => rmSync(home, { recursive: true, force: true }));

const TOKEN = "a".repeat(64);

async function server(logs: string[] = []): Promise<ControlServer> {
  return startControlServer({
    port: 0,
    host: "127.0.0.1",
    controlToken: TOKEN,
    webDist: path.join(home, "no-such-dist"),
    store: () => null,
    state: () =>
      ({ onboarding: true, chain: null, node: null, head: 0, peers: [], nodes: [], invite: null }) as never,
    onMessage: () => {},
    onCreate: () => Promise.resolve({ t: "chain", chain: "c", node: "n" } as never),
    onJoin: () => Promise.resolve({ t: "chain", chain: "c", node: "n" } as never),
    log: (message) => logs.push(message),
  });
}

async function forward(
  control: ControlServer,
  body: unknown,
  token: string | null = TOKEN,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`http://127.0.0.1:${String(control.port)}/instance/link`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

describe("single-instance deep-link forwarding", () => {
  it("broadcasts the link to connected windows and counts them", async () => {
    const logs: string[] = [];
    const control = await server(logs);
    const socket = new WebSocket(`ws://127.0.0.1:${String(control.port)}/ws`, [
      "roan-control",
      TOKEN,
    ]);
    try {
      const frames: Record<string, unknown>[] = [];
      socket.on("message", (raw) => frames.push(JSON.parse(String(raw)) as Record<string, unknown>));
      await new Promise<void>((resolve) => socket.once("open", resolve));

      const link = "roan://session/abc";
      const answer = await forward(control, { link });
      assert.equal(answer.status, 200);
      assert.deepEqual(answer.json, { ok: true, clients: 1 });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(frames.some((frame) => frame["t"] === "deep_link" && frame["link"] === link));

      // A plain relaunch forwards focus only.
      const relaunch = await forward(control, {});
      assert.deepEqual(relaunch.json, { ok: true, clients: 1 });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(frames.some((frame) => frame["t"] === "deep_link" && frame["link"] === null));

      // The link itself never reaches a log line.
      assert.ok(logs.every((line) => !line.includes(link)));
    } finally {
      socket.close();
      await control.close();
    }
  });

  it("reports zero windows so the second copy opens its own", async () => {
    const control = await server();
    try {
      const answer = await forward(control, { link: "roan://settings/devices" });
      assert.deepEqual(answer.json, { ok: true, clients: 0 });
    } finally {
      await control.close();
    }
  });

  it("refuses unauthenticated, malformed and non-roan forwards", async () => {
    const control = await server();
    try {
      assert.equal((await forward(control, { link: "roan://session/x" }, null)).status, 401);
      assert.equal((await forward(control, { link: "roan://session/x" }, "b".repeat(64))).status, 401);
      assert.equal((await forward(control, { link: "https://example.com" })).status, 400);
      const get = await fetch(`http://127.0.0.1:${String(control.port)}/instance/link`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(get.status, 405);
    } finally {
      await control.close();
    }
  });
});
