/**
 * Audit + rate-limit frames walking: a real turn's tool decision lands in
 * the persisted local log and comes back over `audit_list`; the
 * `tool_rate_limit` frame reads and writes the synced setting.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { auditFilePath } from "../src/daemon/audit-store.js";
import { startWalkingDaemon } from "./walking-harness.js";

interface AuditReply {
  ok?: boolean;
  entries?: { seq: number; tool: string; decision: string }[];
}

test("a turn's tool decision is persisted and served by audit_list", async () => {
  const daemon = await startWalkingDaemon([
    { chunks: [{ id: "c1", name: "list_dir", arguments: '{"path":"."}' }] },
    { chunks: [{ content: "Listed." }] },
    { chunks: [{ content: "[]" }] },
  ]);
  try {
    daemon.say("list the workspace");
    await daemon.waitIdle();

    const reply = await daemon.request<AuditReply>("audit_list", {});
    assert.equal(reply.ok, true);
    assert.ok(
      reply.entries?.some((entry) => entry.tool === "list_dir" && entry.decision === "allow"),
      JSON.stringify(reply.entries),
    );
    const denied = await daemon.request<AuditReply>("audit_list", { decision: "deny" });
    assert.deepEqual(denied.entries, []);

    // Persisted in the local workspace, not the chain.
    const onDisk = await readFile(auditFilePath(daemon.paths.workspace), "utf8");
    assert.match(onDisk, /"tool":"list_dir"/);
    assert.equal(daemon.events().some((event) => JSON.stringify(event.data).includes("audit")), false);
  } finally {
    await daemon.close();
  }
});

test("tool_rate_limit frame reads, writes, and rejects nonsense", async () => {
  const daemon = await startWalkingDaemon([]);
  try {
    const before = await daemon.request<{ ok?: boolean; toolRateLimit?: unknown }>("tool_rate_limit", {});
    assert.deepEqual(before.toolRateLimit, { limit: 300, windowSeconds: 60, burst: 60 });

    const saved = await daemon.request<{ ok?: boolean; toolRateLimit?: unknown }>("tool_rate_limit", {
      limit: 10,
      windowSeconds: 30,
      burst: 3,
    });
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.toolRateLimit, { limit: 10, windowSeconds: 30, burst: 3 });

    const after = await daemon.request<{ toolRateLimit?: unknown }>("tool_rate_limit", {});
    assert.deepEqual(after.toolRateLimit, { limit: 10, windowSeconds: 30, burst: 3 });

    const bad = await daemon.request<{ ok?: boolean; error?: string }>("tool_rate_limit", { limit: -1 });
    assert.equal(bad.ok, false);
    assert.match(bad.error ?? "", /positive number/);
  } finally {
    await daemon.close();
  }
});
