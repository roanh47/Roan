/**
 * Invite and device-revocation frames, walked through the real control
 * handlers: mint shows expiry, revoke kills it, device revoke lands as a
 * chain event, and the audit screen's data carries every attempt.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeJoinCode } from "../src/daemon/control-protocol.js";
import { startWalkingDaemon } from "./walking-harness.js";

test("invite lifecycle and device revoke over control frames", async () => {
  const daemon = await startWalkingDaemon([]);
  try {
    const minted = await daemon.request<{
      ok?: boolean;
      invite?: string;
      inviteId?: string;
      expiresAt?: number;
      error?: string;
    }>("invite_create");
    assert.equal(minted.ok, true, minted.error ?? "");
    assert.ok(typeof minted.invite === "string" && minted.invite.length > 0);
    assert.ok(typeof minted.expiresAt === "number" && minted.expiresAt > Date.now());
    const code = decodeJoinCode(minted.invite);
    assert.equal(code.inviteId, minted.inviteId);
    assert.equal(code.expiresAt, minted.expiresAt);
    // The chain carries the hash and status, never the secret.
    const chainText = JSON.stringify(daemon.events());
    assert.ok(chainText.includes("invite_create"));
    assert.ok(!chainText.includes(code.inviteSecret));

    const revoked = await daemon.request<{ ok?: boolean }>("invite_revoke", {
      id: minted.inviteId,
    });
    assert.equal(revoked.ok, true);
    const again = await daemon.request<{ ok?: boolean; error?: string }>("invite_revoke", {
      id: minted.inviteId,
    });
    assert.equal(again.ok, false);
    assert.match(again.error ?? "", /already revoked/);

    daemon.seed("node", { node: "node-phone", name: "Phone", host: "100.64.0.9", port: 6769 });
    const kicked = await daemon.request<{ ok?: boolean; node?: string }>("node_revoke", {
      node: "node-phone",
    });
    assert.equal(kicked.ok, true);
    assert.equal(kicked.node, "node-phone");
    assert.ok(daemon.events().some((event) => event.type === "node_revoke"));

    const audit = await daemon.request<{
      ok?: boolean;
      entries?: { tool: string; decision: string; reason: string }[];
    }>("audit_list", { limit: 100 });
    const reasons = (audit.entries ?? []).map((entry) => `${entry.tool}: ${entry.reason}`).join("\n");
    assert.match(reasons, /pairing: invite .* minted/);
    assert.match(reasons, /pairing: invite .* revoked .* before use/);
    assert.match(reasons, /device_revoke: device node-phone revoked/);
    assert.ok(!reasons.includes(code.inviteSecret));
  } finally {
    await daemon.close();
  }
});
