import assert from "node:assert/strict";
import { test } from "node:test";

import { EventStore } from "../chain/store.js";
import { createAuditLog } from "../safety/audit-log.js";
import { decodeJoinCode } from "./control-protocol.js";
import { ensureOwnCredential } from "./device-credential.js";
import type { Identity } from "./identity.js";
import { InviteService } from "./invites.js";
import { revokeNode } from "./membership.js";

const CHAIN = "chain-1";
const SELF: Identity = {
  nodeId: "node-a",
  chainId: CHAIN,
  token: "secret-a",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function setup(now = () => 1_000_000) {
  const store = EventStore.open(":memory:");
  store.append(CHAIN, {
    id: "n-a", node: "node-a", type: "node",
    data: { node: "node-a", name: "Server", host: "100.64.0.1", port: 6769 },
  });
  const audit = createAuditLog({ capacity: 100 });
  const service = new InviteService({
    session: () => ({ identity: SELF, store }),
    hosts: () => ["100.64.0.1"],
    port: 6769,
    audit,
    now,
  });
  return { store, audit, service };
}

test("mint shows a code with expiry; redeeming registers the joiner once", () => {
  const { store, audit, service } = setup();
  const minted = service.mint();
  assert.equal(minted.expiresAt, 1_000_000 + 15 * 60_000);
  const code = decodeJoinCode(minted.code);
  assert.equal(code.expiresAt, minted.expiresAt);
  assert.equal(service.current()?.id, minted.id);
  assert.equal(service.list()[0]?.status, "pending");

  const joined = service.authorize(
    { node: "node-b", inviteId: code.inviteId, inviteSecret: code.inviteSecret },
    "secret-b",
    "100.64.0.9",
  );
  assert.deepEqual(joined, { ok: true, via: "invite" });
  assert.equal(service.current(), null, "a redeemed invite is no longer shown");
  assert.equal(service.list()[0]?.status, "redeemed");
  assert.equal(service.list()[0]?.redeemedBy, "node-b");

  // The same device reconnects with its own secret; the invite stays dead.
  assert.deepEqual(service.authorize({ node: "node-b" }, "secret-b", "100.64.0.9"), {
    ok: true, via: "credential",
  });
  const second = service.authorize(
    { node: "node-c", inviteId: code.inviteId, inviteSecret: code.inviteSecret },
    "secret-c",
    "100.64.0.10",
  );
  assert.equal(second.ok, false);
  if (!second.ok) assert.match(second.message, /already used/);

  const reasons = audit.list().map((entry) => entry.reason).join("\n");
  assert.match(reasons, /minted/);
  assert.match(reasons, /redeemed by node-b/);
  assert.match(reasons, /refused.*used/);
  assert.ok(!reasons.includes(code.inviteSecret), "audit never carries the secret");
  assert.ok(!JSON.stringify(store.read(CHAIN, 1, 100)).includes(code.inviteSecret));
  store.close();
});

test("a revoked invite is refused with the revoked reason and audited", () => {
  const { audit, service } = setup();
  const minted = service.mint();
  const code = decodeJoinCode(minted.code);
  service.revoke(minted.id);
  assert.equal(service.current(), null);
  const verdict = service.authorize(
    { node: "node-b", inviteId: code.inviteId, inviteSecret: code.inviteSecret },
    "secret-b",
    "100.64.0.9",
  );
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.match(verdict.message, /was revoked/);
  assert.match(audit.list().map((e) => e.reason).join("\n"), /revoked by node-a before use/);
  assert.throws(() => service.revoke(minted.id), /already revoked/);
});

test("an expired invite is refused as expired", () => {
  let at = 1_000_000;
  const { service } = setup(() => at);
  const minted = service.mint();
  const code = decodeJoinCode(minted.code);
  at = minted.expiresAt;
  assert.equal(service.current(), null);
  assert.equal(service.list()[0]?.status, "expired");
  const verdict = service.authorize(
    { node: "node-b", inviteId: code.inviteId, inviteSecret: code.inviteSecret },
    "secret-b",
    "100.64.0.9",
  );
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.match(verdict.message, /has expired/);
});

test("a revoked device cannot sync with its old secret or a fresh invite", () => {
  const { store, service } = setup();
  const minted = service.mint();
  const code = decodeJoinCode(minted.code);
  service.authorize(
    { node: "node-b", inviteId: code.inviteId, inviteSecret: code.inviteSecret },
    "secret-b",
    "100.64.0.9",
  );
  store.append(CHAIN, {
    id: "n-b", node: "node-b", type: "node",
    data: { node: "node-b", name: "Phone", host: "100.64.0.9", port: 6769 },
  });
  const revoked = revokeNode(store, CHAIN, "node-a", "node-b");
  assert.equal(revoked.ok, true);
  // Idempotent, and self-revocation is refused.
  assert.equal(revokeNode(store, CHAIN, "node-a", "node-b").ok, true);
  assert.equal(revokeNode(store, CHAIN, "node-a", "node-a").ok, false);

  const again = service.authorize({ node: "node-b" }, "secret-b", "100.64.0.9");
  assert.equal(again.ok, false);
  if (!again.ok) assert.match(again.message, /was revoked/);

  const fresh = decodeJoinCode(service.mint().code);
  const rejoinOldId = service.authorize(
    { node: "node-b", inviteId: fresh.inviteId, inviteSecret: fresh.inviteSecret },
    "secret-b",
    "100.64.0.9",
  );
  assert.equal(rejoinOldId.ok, false, "the old node id stays revoked even with an invite");
  const rejoinNewId = service.authorize(
    { node: "node-b2", inviteId: fresh.inviteId, inviteSecret: fresh.inviteSecret },
    "secret-b2",
    "100.64.0.9",
  );
  assert.equal(rejoinNewId.ok, true, "the person returns as a new device");
  store.close();
});

test("an unknown device with no invite is refused and audited", () => {
  const { audit, service } = setup();
  const verdict = service.authorize({ node: "node-x" }, "whatever", "1.2.3.4");
  assert.equal(verdict.ok, false);
  assert.match(audit.list().at(-1)?.reason ?? "", /unknown device node-x/);
});

test("ensureOwnCredential migrates a shared-token device to its own secret", () => {
  const { store, service } = setup();
  const migrated = ensureOwnCredential(store, SELF);
  assert.equal(migrated.changed, true);
  assert.notEqual(migrated.identity.token, SELF.token);
  assert.equal(migrated.identity.legacyToken, SELF.token);
  // Second run is a no-op: the registered hash matches the new secret.
  assert.equal(ensureOwnCredential(store, migrated.identity).changed, false);
  // A peer that has the registration accepts the new secret, not the shared one.
  const withNew = new InviteService({
    session: () => ({ identity: migrated.identity, store }),
    hosts: () => ["100.64.0.1"],
    port: 6769,
  });
  assert.equal(withNew.authorize({ node: "node-a" }, migrated.identity.token, "x").ok, true);
  assert.equal(service.authorize({ node: "node-a" }, SELF.token, "x").ok, false);
  store.close();
});

test("ensureOwnCredential never writes for an unredeemed joiner", () => {
  const store = EventStore.open(":memory:");
  const joiner: Identity = {
    nodeId: "node-b", chainId: CHAIN, token: "secret-b",
    createdAt: "2026-01-01T00:00:00.000Z", inviteId: "inv-1", inviteSecret: "s",
  };
  const result = ensureOwnCredential(store, joiner);
  assert.equal(result.changed, false);
  assert.equal(store.head(CHAIN), 0, "the adopted chain must not be forked at seq 1");
  store.close();
});
