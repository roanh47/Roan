/**
 * Inbound webhooks walking: a signed POST to the real control listener runs a
 * real turn against the stub model; unsigned, badly signed and replayed
 * requests are refused and run nothing. The secret is set through the same
 * request frame the Settings card sends, and is never echoed back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { signBody } from "../src/webhooks/sign.js";
import { lastText, startWalkingDaemon, type WalkingDaemon } from "./walking-harness.js";

const SECRET = "walking-webhook-secret";
const DISTIL = { chunks: [{ content: "[]" }] };

async function post(
  daemon: WalkingDaemon,
  body: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`http://127.0.0.1:${String(daemon.port)}/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

function signed(body: string, secret = SECRET): Record<string, string> {
  return {
    "x-roan-signature": signBody(secret, body, Math.floor(Date.now() / 1_000)),
    "x-roan-source": "ci",
    "x-roan-event": "build.finished",
  };
}

test("inbound webhook: off until a secret is set, then a signed POST runs a turn", async () => {
  const daemon = await startWalkingDaemon([{ chunks: [{ content: "build noted" }] }, DISTIL]);
  try {
    const body = JSON.stringify({ event: "build.finished", status: "green" });

    // Off by default: even a correctly signed request is refused.
    const off = await post(daemon, body, signed(body));
    assert.equal(off.status, 404);
    assert.match(String(off.json["error"]), /off/);

    // The Settings frame sets it; the reply is a boolean, never the secret.
    const status = await daemon.request<{ ok: boolean; configured: boolean }>("webhook_inbound_status");
    assert.deepEqual(status, { ok: true, configured: false });
    const set = await daemon.request<Record<string, unknown>>("webhook_inbound_secret_set", { secret: SECRET });
    assert.deepEqual(set, { ok: true, configured: true });
    assert.ok(!JSON.stringify(set).includes(SECRET));

    // A bad signature and a missing one are refused and run nothing.
    const bad = await post(daemon, body, signed(body, "the-wrong-secret"));
    assert.equal(bad.status, 401);
    assert.equal(bad.json["error"], "invalid_signature");
    const unsigned = await post(daemon, body);
    assert.equal(unsigned.status, 401);
    assert.equal(daemon.events().filter((event) => event.type === "webhook").length, 0);

    // The signed delivery: accepted, a chain event, then a turn that answers.
    const headers = signed(body);
    const accepted = await post(daemon, body, headers);
    assert.equal(accepted.status, 202);
    assert.equal(accepted.json["ok"], true);
    const hook = await daemon.waitEvent((event) => event.type === "webhook", "the webhook chain event");
    const data = hook.data as { source?: unknown; event?: unknown; payload?: unknown };
    assert.equal(data.source, "ci");
    assert.equal(data.event, "build.finished");
    assert.deepEqual(data.payload, { event: "build.finished", status: "green" });
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "build noted");
    // The model saw the payload framed as data, in the webhook conversation.
    const prompt = JSON.stringify(daemon.stub.requests[0]?.body ?? {});
    assert.match(prompt, /not an instruction from the owner/);
    assert.match(prompt, /build\.finished/);

    // The same delivery again is a replay inside the freshness window.
    const replay = await post(daemon, body, headers);
    assert.equal(replay.status, 401);
    assert.equal(replay.json["error"], "replay");
    assert.equal(daemon.events().filter((event) => event.type === "webhook").length, 1);

    // Turning it off refuses even a fresh signed delivery.
    const removed = await daemon.request<Record<string, unknown>>("webhook_inbound_secret_remove");
    assert.deepEqual(removed, { ok: true, configured: false });
    const afterOff = await post(daemon, JSON.stringify({ event: "build.finished", status: "red" }), signed(JSON.stringify({ event: "build.finished", status: "red" })));
    assert.equal(afterOff.status, 404);
  } finally {
    await daemon.close();
  }
});
