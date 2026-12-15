/**
 * Property suite: the invite/revoke state machine and device access fold.
 *
 * Random event soup over a small id pool — creates, revokes, redeems,
 * credentials, node revokes, noise and malformed payloads in any order —
 * checked against a small oracle model of the contract: the first valid
 * create stands, the first terminal statement (revoke or redeem, whenever
 * it folds) stands, terminal states never move again, replaying the whole
 * chain changes nothing, and `evaluateInvite` accepts exactly the pending,
 * unexpired invite whose secret matches.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Event, EventType } from "../protocol/types.js";
import { checkProperty, shrinkList, type Rng } from "../testing/property.js";
import {
  evaluateInvite,
  foldDeviceAccess,
  foldInvites,
  hashSecret,
  secretMatchesHash,
  type InviteRecord,
} from "./invites.js";

const IDS = ["inv-1", "inv-2", "inv-3"] as const;
const NODES = ["laptop", "phone", "tablet"] as const;
const JUNK: readonly unknown[] = [null, 42, "x", [], {}, { id: 7 }, { id: "" }, { node: null }];

function genEvent(rng: Rng, seq: number): Event {
  const kind = rng.pick([
    "invite_create", "invite_create", "invite_revoke", "invite_redeem",
    "device_credential", "node_revoke", "message", "junk",
  ] as const);
  const id = rng.pick(IDS);
  const node = rng.pick(NODES);
  let type: EventType = "message";
  let data: unknown = { text: "noise" };
  if (kind === "invite_create") {
    type = kind;
    data = rng.bool(0.85)
      ? { id, secretHash: hashSecret(`secret-${id}`), expiresAt: rng.int(0, 20_000), by: node }
      : { id, secretHash: rng.pick(["", 9, null]), expiresAt: rng.pick(["soon", Number.NaN, null]) };
  } else if (kind === "invite_revoke") {
    type = kind;
    data = { id, by: node };
  } else if (kind === "invite_redeem") {
    type = kind;
    data = { id, node };
  } else if (kind === "device_credential") {
    type = kind;
    data = { node, secretHash: hashSecret(`device-${node}-${String(seq)}`) };
  } else if (kind === "node_revoke") {
    type = kind;
    data = { node, by: rng.pick(NODES) };
  } else if (kind === "junk") {
    type = rng.pick(["invite_create", "invite_revoke", "device_credential", "node_revoke"] as const);
    data = rng.pick(JUNK);
  }
  return { v: 1, chain: "c", seq, id: `e${String(seq)}`, node, ts: seq, type, data };
}

function genChain(rng: Rng): Event[] {
  return rng.array(rng.int(0, 24), (r, i) => genEvent(r, i + 1));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Oracle: first valid create + first terminal statement per id. */
function modelInvites(events: readonly Event[]): Map<string, InviteRecord> {
  const creates = new Map<string, InviteRecord>();
  const terminal = new Map<string, { status: "revoked" | "redeemed"; redeemedBy: string | null }>();
  for (const event of events) {
    const data = asRecord(event.data);
    const id = data?.["id"];
    if (data === null || typeof id !== "string" || id === "") continue;
    if (event.type === "invite_create" && !creates.has(id)) {
      const secretHash = data["secretHash"];
      const expiresAt = data["expiresAt"];
      if (typeof secretHash === "string" && secretHash !== "" &&
          typeof expiresAt === "number" && Number.isFinite(expiresAt)) {
        const by = data["by"];
        creates.set(id, {
          id, secretHash, expiresAt,
          createdBy: typeof by === "string" && by !== "" ? by : event.node,
          status: "pending", redeemedBy: null,
        });
      }
    } else if ((event.type === "invite_revoke" || event.type === "invite_redeem") && !terminal.has(id)) {
      const node = data["node"];
      terminal.set(id, {
        status: event.type === "invite_revoke" ? "revoked" : "redeemed",
        redeemedBy: event.type === "invite_redeem"
          ? (typeof node === "string" && node !== "" ? node : event.node)
          : null,
      });
    }
  }
  for (const [id, record] of creates) {
    const end = terminal.get(id);
    if (end !== undefined) creates.set(id, { ...record, status: end.status, redeemedBy: end.redeemedBy });
  }
  return creates;
}

describe("property: invite fold", () => {
  it("matches the first-create / first-terminal oracle on any event order", () => {
    checkProperty({ seed: 0x9b01, runs: 600, shrink: shrinkList }, genChain, (events) => {
      assert.deepEqual(foldInvites(events), modelInvites(events));
    });
  });

  it("is deterministic and replay-idempotent: folding the chain twice changes nothing", () => {
    checkProperty({ seed: 0x9b02, runs: 400, shrink: shrinkList }, genChain, (events) => {
      assert.deepEqual(foldInvites(events), foldInvites(events), "same chain, same fold");
      assert.deepEqual(foldInvites([...events, ...events]), foldInvites(events), "replay is a no-op");
      const access = foldDeviceAccess(events);
      const replayed = foldDeviceAccess([...events, ...events]);
      assert.deepEqual(replayed.credentials, access.credentials);
      assert.deepEqual(replayed.revokedAtSeq, access.revokedAtSeq);
    });
  });

  it("terminal states are absorbing across every prefix of the chain", () => {
    checkProperty({ seed: 0x9b03, runs: 300, shrink: shrinkList }, genChain, (events) => {
      const full = foldInvites(events);
      for (let end = 0; end <= events.length; end++) {
        for (const [id, record] of foldInvites(events.slice(0, end))) {
          if (record.status !== "pending") {
            assert.equal(full.get(id)?.status, record.status, `${id} never leaves ${record.status}`);
            assert.equal(full.get(id)?.redeemedBy, record.redeemedBy);
          }
        }
      }
    });
  });

  it("a revoke or redeem folded before its create still spends the invite", () => {
    // Regression: the terminal event used to be dropped as unknown, and
    // the later create resurrected the invite as pending and usable.
    checkProperty({ seed: 0x9b04, runs: 200 }, (rng) => ({
      id: rng.pick(IDS),
      terminal: rng.pick(["invite_revoke", "invite_redeem"] as const),
      noise: genChain(rng).filter((e) => asRecord(e.data)?.["id"] !== "inv-1"),
    }), ({ terminal, noise }) => {
      const events: Event[] = [
        { v: 1, chain: "c", seq: 1, id: "t", node: "laptop", ts: 1, type: terminal, data: { id: "inv-1", node: "phone", by: "laptop" } },
        ...noise.map((e, i) => ({ ...e, seq: i + 2 })),
        { v: 1, chain: "c", seq: noise.length + 2, id: "c1", node: "laptop", ts: 99, type: "invite_create",
          data: { id: "inv-1", secretHash: hashSecret("secret-inv-1"), expiresAt: 999_999, by: "laptop" } },
      ];
      const record = foldInvites(events).get("inv-1");
      assert.equal(record?.status, terminal === "invite_revoke" ? "revoked" : "redeemed");
      assert.equal(evaluateInvite(foldInvites(events), "inv-1", "secret-inv-1", 10).ok, false);
    });
  });
});

describe("property: evaluateInvite and secret checks", () => {
  it("accepts exactly pending + unexpired + matching secret, with the documented refusal order", () => {
    checkProperty({ seed: 0x9b05, runs: 600 }, (rng) => ({
      events: genChain(rng),
      id: rng.pick([...IDS, "inv-unknown"]),
      secret: rng.pick(["secret-inv-1", "secret-inv-2", "secret-inv-3", "wrong-secret-value"]),
      now: rng.int(-1_000, 25_000),
    }), ({ events, id, secret, now }) => {
      const invites = foldInvites(events);
      const verdict = evaluateInvite(invites, id, secret, now);
      const record = invites.get(id);
      const expectedOk = record !== undefined && record.status === "pending" &&
        now < record.expiresAt && secretMatchesHash(secret, record.secretHash);
      assert.equal(verdict.ok, expectedOk);
      if (!verdict.ok) {
        assert.ok(!verdict.message.includes(secret), "a refusal never echoes the secret");
        const reason =
          record === undefined ? "unknown"
          : !secretMatchesHash(secret, record.secretHash) ? "invalid"
          : record.status === "revoked" ? "revoked"
          : record.status === "redeemed" ? "used"
          : "expired";
        assert.equal(verdict.reason, reason);
      }
    });
  });

  it("secretMatchesHash is exact and never throws on malformed hashes", () => {
    checkProperty({ seed: 0x9b06, runs: 400 }, (rng) => ({
      secret: rng.string("abcXYZ019 -_", 0, 24),
      other: rng.string("abcXYZ019 -_", 0, 24),
      junkHash: rng.string("ghijklmnopqrstuvwxyz!@# ", 0, 80),
    }), ({ secret, other, junkHash }) => {
      assert.ok(secretMatchesHash(secret, hashSecret(secret)));
      assert.equal(secretMatchesHash(other, hashSecret(secret)), other === secret);
      assert.equal(secretMatchesHash(secret, junkHash), junkHash.toLowerCase() === hashSecret(secret));
      assert.equal(hashSecret(secret).length, 64, "SHA-256 hex");
    });
  });
});

describe("property: device access fold", () => {
  it("newest credential wins, first revocation stands, revocation is never undone", () => {
    checkProperty({ seed: 0x9b07, runs: 500, shrink: shrinkList }, genChain, (events) => {
      const access = foldDeviceAccess(events);
      const credentials = new Map<string, string>();
      const revokedAtSeq = new Map<string, number>();
      for (const event of events) {
        const data = asRecord(event.data);
        const node = data?.["node"];
        if (data === null || typeof node !== "string" || node === "") continue;
        if (event.type === "device_credential" && typeof data["secretHash"] === "string" && data["secretHash"] !== "") {
          credentials.set(node, data["secretHash"]);
        }
        if (event.type === "node_revoke" && !revokedAtSeq.has(node)) revokedAtSeq.set(node, event.seq);
      }
      assert.deepEqual(access.credentials, credentials);
      assert.deepEqual(access.revokedAtSeq, revokedAtSeq);
      // Appending a fresh credential for a revoked node must not clear it.
      for (const node of revokedAtSeq.keys()) {
        const later: Event = { v: 1, chain: "c", seq: 10_000, id: "late", node, ts: 1,
          type: "device_credential", data: { node, secretHash: hashSecret("late") } };
        assert.equal(foldDeviceAccess([...events, later]).revokedAtSeq.get(node), revokedAtSeq.get(node));
      }
    });
  });
});
