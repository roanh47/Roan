/**
 * First run, walked: the untouched default is not a chosen model, a bad
 * key and an unreachable provider each fail with their recovery named,
 * pairing a second browser recovers from a wrong code, the setup guide
 * dismissal is a synced setting, and after model setup the first turn
 * answers. The model is the stub provider; no real key anywhere.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadSettings } from "../src/daemon/settings.js";
import { startWalkingDaemon, type WalkingDaemon } from "./walking-harness.js";

interface StateData {
  modelConfigured?: boolean;
  setupGuideDismissed?: boolean;
  model?: string;
  provider?: string;
}

/** Asks for state and returns the newest state frame's data. */
async function latestState(daemon: WalkingDaemon): Promise<StateData> {
  const before = daemon.frames.filter((frame) => frame["t"] === "state").length;
  daemon.send({ t: "state" });
  const frame = await daemon.waitFrame(
    () => daemon.frames.filter((entry) => entry["t"] === "state").length > before,
    "a fresh state frame",
  ).catch(() => null);
  void frame;
  const states = daemon.frames.filter((entry) => entry["t"] === "state");
  const last = states.at(-1);
  assert.ok(last !== undefined, "the daemon answered with state");
  return last["data"] as StateData;
}

function errorTexts(daemon: WalkingDaemon): string[] {
  return daemon
    .events()
    .filter((event) => event.type === "error")
    .map((event) => {
      const data = event.data as { message?: unknown } | null;
      return typeof data?.message === "string" ? data.message : "";
    });
}

test("first run: default model, bad key, unreachable, pairing recovery, first turn", async () => {
  const daemon = await startWalkingDaemon([
    { error: { status: 401, body: JSON.stringify({ error: "invalid api key" }) } },
  ]);
  try {
    // First launch state: back to the untouched default a fresh chain
    // starts with. The guide must see "no model chosen", not LM Studio.
    await daemon.request("settings_save", {
      provider: "lmstudio",
      model: "local-model",
      baseUrl: "http://127.0.0.1:1234/v1",
      apiKey: "",
    });
    let state = await latestState(daemon);
    assert.equal(state.modelConfigured, false);
    assert.equal(state.setupGuideDismissed, false);

    // A join with a nonsense code is refused in words the screen can
    // pair with its recovery hint, and nothing about the chain changes.
    const framesBefore = daemon.frames.length;
    daemon.send({ t: "join_chain", code: "not-a-code!!" });
    await daemon.waitFrame(
      (frame) =>
        daemon.frames.indexOf(frame) >= framesBefore && frame["t"] === "control_error",
      "the refused join",
    );
    const refusal = daemon.frames
      .slice(framesBefore)
      .find((frame) => frame["t"] === "control_error");
    assert.match(String(refusal?.["message"] ?? ""), /not a Roan invite code/);

    // Model setup with a bad key: the first turn fails naming the key
    // and the screen that fixes it.
    await daemon.request("settings_save", {
      provider: "stub-provider",
      model: "stub-model",
      baseUrl: daemon.stub.baseUrl,
      apiKey: "wrong-key",
    });
    state = await latestState(daemon);
    assert.equal(state.modelConfigured, true);
    daemon.say("hello?");
    await daemon.waitIdle("the bad-key turn to end");
    assert.ok(
      errorTexts(daemon).some(
        (text) => /refused the key/.test(text) && /Models & keys/.test(text),
      ),
      `bad-key guidance in ${JSON.stringify(errorTexts(daemon))}`,
    );
    assert.ok(
      !daemon.logs.join("\n").includes("wrong-key"),
      "the key never reaches a log line",
    );

    // An unreachable provider (nothing listening) fails with its own
    // recovery, after the retry policy has had its attempts.
    await daemon.request("settings_save", { baseUrl: "http://127.0.0.1:9/v1" });
    daemon.say("anyone there?");
    await daemon.waitIdle("the unreachable turn to end");
    assert.ok(
      errorTexts(daemon).some(
        (text) => /could not reach/.test(text) && /must be running on this device/.test(text),
      ),
      `unreachable guidance in ${JSON.stringify(errorTexts(daemon))}`,
    );

    // Pairing a second browser: a wrong code is refused with recovery
    // words, the right code redeems exactly once.
    const offer = await daemon.request<{ ok?: boolean; code?: string }>(
      "control_pairing_create",
    );
    assert.equal(offer.ok, true);
    assert.ok(typeof offer.code === "string" && offer.code.length > 0);
    const redeem = async (code: string): Promise<{ status: number; body: Record<string, unknown> }> => {
      const response = await fetch(`http://127.0.0.1:${String(daemon.port)}/pair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const wrong = await redeem("AAAA-AAAA-AAAA-AAAA");
    assert.equal(wrong.status, 401);
    assert.match(String(wrong.body["error"] ?? ""), /Settings/);
    const right = await redeem(offer.code);
    assert.equal(right.status, 200);
    assert.equal(typeof right.body["controlToken"], "string");
    const replay = await redeem(offer.code);
    assert.equal(replay.status, 401, "a redeemed code is dead");

    // Dismissing the guide is a synced setting: it lands in the config
    // the env carries to every device, and state reports it.
    const dismissed = await daemon.request<{ ok?: boolean; dismissed?: boolean }>(
      "setup_guide",
      { dismissed: true },
    );
    assert.deepEqual(dismissed, { ok: true, dismissed: true });
    state = await latestState(daemon);
    assert.equal(state.setupGuideDismissed, true);
    assert.equal((await loadSettings(daemon.paths)).setupGuideDismissed, true);
    const refused = await daemon.request<{ ok?: boolean; error?: string }>("setup_guide", {
      dismissed: "yes",
    });
    assert.equal(refused.ok, false);

    // Fixed provider, first successful turn: the flow the guide walks.
    await daemon.request("settings_save", { baseUrl: daemon.stub.baseUrl, apiKey: "stub-key" });
    daemon.stub.enqueue({ chunks: [{ content: "first answer, setup complete" }] });
    daemon.say("hello, first turn");
    await daemon.waitIdle("the first turn to end");
    const answer = [...daemon.events()].reverse().find((event) => event.type === "assistant");
    assert.ok(answer !== undefined, "the first turn answered");
    assert.match(JSON.stringify(answer.data), /first answer, setup complete/);
  } finally {
    await daemon.close();
  }
});
