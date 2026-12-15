/**
 * Backup drill walking: schedule the backups through the frame the app
 * sends, back up now, move the chain and config on, then restore the
 * bundle through its frame and verify chain, sessions and config on
 * disk. A tampered bundle is refused by the same route.
 */
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { readSessions } from "../src/chain/sessions.js";
import { EventStore } from "../src/chain/store.js";
import { verifyBackup } from "../src/daemon/backup-verify.js";
import { loadSettings } from "../src/daemon/settings.js";
import { startWalkingDaemon, CHAIN } from "./walking-harness.js";

interface BackupStatus {
  ok: boolean;
  enabled: boolean;
  schedule: string;
  keep: number;
  count: number;
  latest: { path: string; count: number; sessions: number } | null;
  error?: string;
}

test("backup drill: schedule, back up, move on, restore bundle, verify all", async () => {
  const daemon = await startWalkingDaemon();
  try {
    daemon.seed("session", { id: "s1", title: "Drill" });
    daemon.seed("message", { text: "in the bundle", session: "s1" });

    // The schedule is a synced setting, set through the app's frame.
    const scheduled = await daemon.request<BackupStatus>("backup_settings", {
      schedule: "weekly sun 03:30",
      keep: 3,
    });
    assert.equal(scheduled.ok, true);
    assert.equal(scheduled.schedule, "weekly sun 03:30");
    assert.equal(scheduled.keep, 3);
    assert.equal((await loadSettings(daemon.paths)).backup.schedule, "weekly sun 03:30");

    const refused = await daemon.request<BackupStatus>("backup_settings", { schedule: "in 2h" });
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? "", /must repeat/);

    const made = await daemon.request<{ ok: boolean; path: string; count: number; sessions: number }>(
      "backup_now",
    );
    assert.equal(made.ok, true);
    assert.equal(made.count, 2);
    assert.equal(made.sessions, 1);
    assert.equal(verifyBackup(made.path).kind, "bundle");

    const status = await daemon.request<BackupStatus>("backup_status");
    assert.equal(status.count, 1);
    assert.equal(status.latest?.path, made.path);

    // The doctor names the backup state too.
    const doctor = await daemon.request<{ ok: boolean; text: string }>("doctor");
    assert.match(doctor.text, /backup: scheduled \(weekly sun 03:30, keep 3\), 1 bundle/);

    // Life moves on: another message, another model in the config.
    daemon.seed("message", { text: "after the bundle", session: "s1" });
    const configBefore = readFileSync(daemon.paths.configFile, "utf8");
    writeFileSync(
      daemon.paths.configFile,
      JSON.stringify({ ...(JSON.parse(configBefore) as Record<string, unknown>), model: "later-model" }),
      "utf8",
    );

    // A tampered bundle is refused before anything moves.
    appendFileSync(join(made.path, "chain.jsonl"), "\n");
    const tampered = await daemon.request<{ ok: boolean; error: string }>("restore_backup", {
      path: made.path,
      confirm: true,
    });
    assert.equal(tampered.ok, false);
    assert.match(tampered.error, /bytes|checksum/);
    // Undo the tamper exactly (the appended newline) and restore for real.
    const chainText = readFileSync(join(made.path, "chain.jsonl"), "utf8");
    writeFileSync(join(made.path, "chain.jsonl"), chainText.slice(0, -1), "utf8");
    assert.equal(verifyBackup(made.path).count, 2);

    const restored = await daemon.request<{
      ok: boolean;
      imported: number;
      sessions: number;
      configRestored: boolean;
      verifiedKind: string;
      parkedBackup: string | null;
    }>("restore_backup", { path: made.path, confirm: true });
    assert.equal(restored.ok, true);
    assert.equal(restored.imported, 2);
    assert.equal(restored.sessions, 1);
    assert.equal(restored.configRestored, true);
    assert.equal(restored.verifiedKind, "bundle");
    assert.ok(restored.parkedBackup !== null && existsSync(restored.parkedBackup));
    assert.ok(existsSync(`${restored.parkedBackup as string}.manifest.json`));

    // Chain, sessions and config on disk are the bundle's, not the later ones.
    const store = EventStore.open(daemon.paths.database);
    try {
      const events = store.read(CHAIN, 1, 100);
      assert.deepEqual(
        events.map((event) => (event.data as { text?: unknown } | null)?.text).filter(Boolean),
        ["in the bundle"],
      );
      assert.deepEqual(readSessions(events).all.map((session) => session.title), ["Drill"]);
    } finally {
      store.close();
    }
    assert.notEqual((await loadSettings(daemon.paths)).model, "later-model");
    assert.equal((await loadSettings(daemon.paths)).backup.schedule, "weekly sun 03:30");
  } finally {
    await daemon.close();
  }
});

test("chain export carries a verified sidecar manifest", async () => {
  const daemon = await startWalkingDaemon();
  try {
    daemon.seed("session", { id: "s1", title: "Exported" });
    const exported = await daemon.request<{
      ok: boolean;
      path: string;
      manifestPath: string;
      verified: boolean;
      sha256: string;
      sessions: number;
    }>("export", { what: "chain" });
    assert.equal(exported.ok, true);
    assert.equal(exported.verified, true);
    assert.equal(exported.sessions, 1);
    assert.match(exported.sha256, /^[0-9a-f]{64}$/);
    assert.ok(existsSync(exported.manifestPath));
    assert.equal(verifyBackup(exported.path).kind, "export");
  } finally {
    await daemon.close();
  }
});
