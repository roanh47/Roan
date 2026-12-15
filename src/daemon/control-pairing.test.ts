import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { startControlServer, type ControlServer } from "./control.js";
import { ControlPairing, formatPairingCode, normalizePairingCode } from "./control-pairing.js";

describe("pairing codes", () => {
  it("are grouped, unambiguous, and normalize what a human types", () => {
    let at = 1_000;
    const pairing = new ControlPairing(() => at);
    const offer = pairing.create();
    assert.match(offer.code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    assert.equal(offer.expiresAt, at + 5 * 60_000);
    assert.equal(normalizePairingCode(offer.code.toLowerCase()), offer.code.replace(/-/g, ""));
    assert.equal(formatPairingCode(offer.code.replace(/-/g, "")), offer.code);
    assert.equal(normalizePairingCode("too-short"), null);
    assert.equal(normalizePairingCode("!!!!-!!!!-!!!!-!!!!"), null);
    at += 1;
    assert.equal(pairing.pending(), true);
  });

  it("redeem once; reuse and wrong codes fail", () => {
    const pairing = new ControlPairing(() => 1_000);
    const offer = pairing.create();
    assert.deepEqual(pairing.redeem("0000-0000-0000-0000", "100.64.0.2"), {
      ok: false,
      reason: "invalid",
    });
    assert.deepEqual(pairing.redeem(offer.code, "100.64.0.2"), { ok: true });
    assert.deepEqual(pairing.redeem(offer.code, "100.64.0.2"), { ok: false, reason: "none" });
    assert.equal(pairing.pending(), false);
  });

  it("expire, and minting a new code kills the old one", () => {
    let at = 1_000;
    const pairing = new ControlPairing(() => at);
    const first = pairing.create();
    const second = pairing.create();
    assert.notEqual(first.code, second.code);
    assert.deepEqual(pairing.redeem(first.code, "100.64.0.2"), { ok: false, reason: "invalid" });
    at += 5 * 60_000;
    assert.deepEqual(pairing.redeem(second.code, "100.64.0.2"), { ok: false, reason: "expired" });
    assert.equal(pairing.pending(), false);
  });

  it("rate-limits a guessing source and burns the code after ten failures", () => {
    const pairing = new ControlPairing(() => 1_000);
    const offer = pairing.create();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal(pairing.redeem("0000-0000-0000-0000", "100.64.0.9").ok, false);
    }
    // The sixth attempt from that source is refused before checking,
    // even with the right code.
    assert.deepEqual(pairing.redeem(offer.code, "100.64.0.9"), {
      ok: false,
      reason: "rate-limited",
    });
    // Another source still can — until the code's own budget burns.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      pairing.redeem("0000-0000-0000-0000", `100.64.0.${String(20 + attempt)}`);
    }
    assert.equal(pairing.pending(), false);
    assert.deepEqual(pairing.redeem(offer.code, "100.64.0.2"), { ok: false, reason: "none" });
  });

  it("cancel kills the outstanding code", () => {
    const pairing = new ControlPairing(() => 1_000);
    const offer = pairing.create();
    pairing.cancel();
    assert.deepEqual(pairing.redeem(offer.code, "100.64.0.2"), { ok: false, reason: "none" });
  });
});

const home = mkdtempSync(path.join(tmpdir(), "roan-pairing-"));
after(() => rmSync(home, { recursive: true, force: true }));
const TOKEN = "a".repeat(64);

async function server(pairing: ControlPairing, logs: string[] = []): Promise<ControlServer> {
  return startControlServer({
    port: 0,
    host: "127.0.0.1",
    controlToken: TOKEN,
    pairing,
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

async function redeem(
  control: ControlServer,
  code: string,
  origin?: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`http://127.0.0.1:${String(control.port)}/pair`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(origin === undefined ? {} : { origin }),
    },
    body: JSON.stringify({ code }),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

describe("POST /pair", () => {
  it("hands the token over once, then the code is dead", async () => {
    const logs: string[] = [];
    const pairing = new ControlPairing();
    const control = await server(pairing, logs);
    try {
      const offer = pairing.create();
      const wrong = await redeem(control, "0000-0000-0000-0000");
      assert.equal(wrong.status, 401);
      const right = await redeem(control, offer.code);
      assert.equal(right.status, 200);
      assert.deepEqual(right.json, { ok: true, controlToken: TOKEN });
      const reuse = await redeem(control, offer.code);
      assert.equal(reuse.status, 401);
      // Neither the code nor the token reaches a log line.
      assert.ok(logs.every((line) => !line.includes(offer.code) && !line.includes(TOKEN)));
    } finally {
      await control.close();
    }
  });

  it("a foreign browser origin may not guess codes", async () => {
    const pairing = new ControlPairing();
    const control = await server(pairing);
    try {
      const offer = pairing.create();
      const answer = await redeem(control, offer.code, "https://evil.example");
      assert.equal(answer.status, 403);
      // The code survived: the owner can still redeem it.
      assert.equal((await redeem(control, offer.code)).status, 200);
    } finally {
      await control.close();
    }
  });

  it("rate-limits repeated guessing with 429", async () => {
    const pairing = new ControlPairing();
    const control = await server(pairing);
    try {
      pairing.create();
      let status = 0;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        status = (await redeem(control, "0000-0000-0000-0000")).status;
      }
      assert.equal(status, 429);
    } finally {
      await control.close();
    }
  });
});
