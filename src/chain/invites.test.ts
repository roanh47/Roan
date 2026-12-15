import assert from "node:assert/strict";
import { test } from "node:test";

import {
  evaluateInvite,
  foldDeviceAccess,
  foldInvites,
  hashSecret,
  secretMatchesHash,
} from "./invites.js";
import type { Event, EventType } from "../protocol/types.js";

function ev(seq: number, type: EventType, data: unknown, node = "node-a"): Event {
  return { v: 1, chain: "c", seq, id: `e${String(seq)}`, node, ts: seq, type, data };
}

const created = ev(1, "invite_create", {
  id: "inv-1",
  secretHash: hashSecret("s3cret"),
  expiresAt: 10_000,
  by: "node-a",
});

test("a pending invite with the right secret before expiry is accepted", () => {
  const verdict = evaluateInvite(foldInvites([created]), "inv-1", "s3cret", 9_999);
  assert.equal(verdict.ok, true);
});

test("an expired invite is refused as expired, at the expiry instant too", () => {
  for (const now of [10_000, 10_001]) {
    const verdict = evaluateInvite(foldInvites([created]), "inv-1", "s3cret", now);
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.equal(verdict.reason, "expired");
  }
});

test("a revoked invite is refused as revoked even before expiry", () => {
  const events = [created, ev(2, "invite_revoke", { id: "inv-1", by: "node-a" })];
  const verdict = evaluateInvite(foldInvites(events), "inv-1", "s3cret", 5_000);
  assert.equal(verdict.ok, false);
  if (!verdict.ok) {
    assert.equal(verdict.reason, "revoked");
    assert.match(verdict.message, /revoked/);
  }
});

test("a redeemed invite cannot be used a second time", () => {
  const events = [created, ev(2, "invite_redeem", { id: "inv-1", node: "node-b" })];
  const verdict = evaluateInvite(foldInvites(events), "inv-1", "s3cret", 5_000);
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.equal(verdict.reason, "used");
});

test("a wrong secret and an unknown id are refused without echoing the secret", () => {
  const wrong = evaluateInvite(foldInvites([created]), "inv-1", "hunter2", 5_000);
  assert.equal(wrong.ok, false);
  if (!wrong.ok) {
    assert.equal(wrong.reason, "invalid");
    assert.ok(!wrong.message.includes("hunter2"));
  }
  const unknown = evaluateInvite(foldInvites([created]), "inv-nope", "s3cret", 5_000);
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.reason, "unknown");
});

test("revoke after redeem and redeem after revoke both keep the first verdict", () => {
  const redeemedFirst = foldInvites([
    created,
    ev(2, "invite_redeem", { id: "inv-1", node: "node-b" }),
    ev(3, "invite_revoke", { id: "inv-1", by: "node-a" }),
  ]);
  assert.equal(redeemedFirst.get("inv-1")?.status, "redeemed");
  const revokedFirst = foldInvites([
    created,
    ev(2, "invite_revoke", { id: "inv-1", by: "node-a" }),
    ev(3, "invite_redeem", { id: "inv-1", node: "node-b" }),
  ]);
  assert.equal(revokedFirst.get("inv-1")?.status, "revoked");
});

test("a replayed invite_create does not resurrect a revoked invite", () => {
  const events = [
    created,
    ev(2, "invite_revoke", { id: "inv-1", by: "node-a" }),
    ev(3, "invite_create", { id: "inv-1", secretHash: hashSecret("s3cret"), expiresAt: 99_000, by: "node-a" }),
  ];
  const verdict = evaluateInvite(foldInvites(events), "inv-1", "s3cret", 5_000);
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.equal(verdict.reason, "revoked");
});

test("device access folds credentials (newest wins) and first revocation seq", () => {
  const access = foldDeviceAccess([
    ev(1, "device_credential", { node: "node-a", secretHash: hashSecret("old") }),
    ev(2, "device_credential", { node: "node-a", secretHash: hashSecret("new") }),
    ev(3, "node_revoke", { node: "node-b", by: "node-a" }),
    ev(4, "node_revoke", { node: "node-b", by: "node-a" }),
  ]);
  assert.equal(access.credentials.get("node-a"), hashSecret("new"));
  assert.equal(access.revokedAtSeq.get("node-b"), 3);
  assert.equal(secretMatchesHash("new", hashSecret("new")), true);
  assert.equal(secretMatchesHash("old", hashSecret("new")), false);
  assert.equal(secretMatchesHash("new", "not-hex!"), false);
});
