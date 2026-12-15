import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { auditFilePath, createPersistedAuditLog, parseAuditLine, recentAuditEntries } from "./audit-store.js";

let home = "";
before(() => {
  home = mkdtempSync(join(tmpdir(), "roan-audit-"));
});
after(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("persisted audit log", () => {
  it("writes JSON lines, restores them, and keeps counting seq", async () => {
    const file = auditFilePath(join(home, "a"));
    const log = createPersistedAuditLog({ file, now: () => 1_700_000_000_000 });
    log.record({ tool: "read_file", decision: "allow", paths: ["/w/a.md"], reason: "no confirmation needed" });
    log.record({ tool: "run_shell", decision: "deny", paths: [], reason: "the user refused this tool call" });
    await log.flush();
    const lines = readFileSync(file, "utf8").trim().split("\n");
    assert.equal(lines.length, 2);
    assert.equal(parseAuditLine(lines[0] ?? "")?.tool, "read_file");

    const restored = createPersistedAuditLog({ file });
    assert.deepEqual(restored.list().map((entry) => entry.seq), [1, 2]);
    const third = restored.record({ tool: "grep", decision: "allow", paths: [], reason: "" });
    assert.equal(third.seq, 3);
    await restored.flush();
  });

  it("redacts secrets out of the stored reason", async () => {
    const file = auditFilePath(join(home, "b"));
    const log = createPersistedAuditLog({ file });
    log.record({
      tool: "write_file",
      decision: "ask",
      paths: ["/w/.env"],
      reason: "Authorization: Bearer sk-secretsecretsecret",
    });
    await log.flush();
    assert.doesNotMatch(readFileSync(file, "utf8"), /sk-secretsecretsecret/);
  });

  it("redacts every field in memory, on disk and on restore, not just the reason", async () => {
    const file = auditFilePath(join(home, "b2"));
    const log = createPersistedAuditLog({ file });
    const secret = "sk-ant-abcdefghijklmnopqrstuvwxyz0123456789";
    log.record({
      tool: "web_fetch",
      decision: "allow",
      paths: [`https://example.test/?token=${secret}`],
      reason: `fetched with ${secret}`,
    });
    // The screen reads the in-memory list: it must already be scrubbed.
    assert.doesNotMatch(JSON.stringify(log.list()), /sk-ant-/);
    await log.flush();
    assert.doesNotMatch(readFileSync(file, "utf8"), /sk-ant-/);
    const restored = createPersistedAuditLog({ file });
    assert.doesNotMatch(JSON.stringify(restored.list()), /sk-ant-/);
    // A legacy line written before full redaction is scrubbed on restore.
    const legacy = parseAuditLine(
      JSON.stringify({ seq: 9, at: 1, tool: "x", decision: "allow", paths: [secret], reason: secret }),
    );
    assert.doesNotMatch(JSON.stringify(legacy), /sk-ant-/);
  });

  it("rotates at the byte cap and keeps only the archives allowed", async () => {
    const dir = join(home, "c");
    const file = auditFilePath(dir);
    const log = createPersistedAuditLog({ file, maxBytes: 200, maxFiles: 3 });
    for (let i = 0; i < 12; i++) {
      log.record({ tool: `tool_${String(i)}`, decision: "allow", paths: [], reason: "x".repeat(40) });
      await log.flush();
    }
    const names = readdirSync(join(dir, "logs")).sort();
    assert.deepEqual(names, ["audit.jsonl", "audit.jsonl.1", "audit.jsonl.2"]);
  });

  it("recentAuditEntries filters and returns newest first", async () => {
    const file = auditFilePath(join(home, "d"));
    const log = createPersistedAuditLog({ file });
    log.record({ tool: "read_file", decision: "allow", paths: ["/w/a.md"], reason: "fine" });
    log.record({ tool: "run_shell", decision: "deny", paths: [], reason: "refused" });
    log.record({ tool: "read_file", decision: "ask", paths: ["/w/b.md"], reason: "owner approved" });
    await log.flush();
    assert.deepEqual(recentAuditEntries(log, {}).map((entry) => entry.seq), [3, 2, 1]);
    assert.deepEqual(recentAuditEntries(log, { decision: "deny" }).map((entry) => entry.seq), [2]);
    assert.deepEqual(recentAuditEntries(log, { query: "b.md" }).map((entry) => entry.seq), [3]);
    assert.deepEqual(recentAuditEntries(log, { limit: 1 }).map((entry) => entry.seq), [3]);
  });

  it("parseAuditLine skips malformed lines instead of throwing", () => {
    assert.equal(parseAuditLine("not json"), null);
    assert.equal(parseAuditLine('{"seq":"1"}'), null);
    assert.equal(parseAuditLine('{"seq":1,"tool":"x","decision":"maybe","paths":[]}'), null);
  });
});
