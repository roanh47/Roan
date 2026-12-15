import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { EventStore } from "../chain/store.js";
import { listBackups } from "./backup-bundle.js";
import { createBackupRunner } from "./backup-runner.js";
import {
  backupDue,
  parseBackupPatch,
  parseBackupSettings,
  DEFAULT_BACKUP_SETTINGS,
} from "./backup-settings.js";
import type { DaemonContext } from "./context.js";
import { ensurePaths, resolvePaths } from "./paths.js";
import { loadSettings } from "./settings.js";
import { saveSettings } from "./settings-write.js";

describe("backup settings", () => {
  it("defaults on, daily, keeping seven; a typo never turns it off", () => {
    assert.deepEqual(parseBackupSettings(undefined), DEFAULT_BACKUP_SETTINGS);
    assert.equal(parseBackupSettings({ enabled: "no" }).enabled, true);
    assert.equal(parseBackupSettings({ enabled: false }).enabled, false);
    assert.equal(parseBackupSettings({ schedule: "whenever" }).schedule, "daily 03:30");
    assert.equal(parseBackupSettings({ schedule: "once 2026-12-20 03:30" }).schedule, "daily 03:30");
    assert.equal(parseBackupSettings({ keep: 0 }).keep, 7);
    assert.equal(parseBackupSettings({ keep: 30 }).keep, 30);
  });

  it("patch validation refuses one-shots, bad keeps and unknown keys", () => {
    assert.throws(() => parseBackupPatch({ schedule: "in 2h" }), /must repeat/);
    assert.throws(() => parseBackupPatch({ schedule: "daily 25:00" }), /cannot be read/);
    assert.throws(() => parseBackupPatch({ keep: 0 }), /1 to 100/);
    assert.throws(() => parseBackupPatch({ keep: 2.5 }), /1 to 100/);
    assert.throws(() => parseBackupPatch({ folder: "/tmp" }), /unknown backup setting/);
    assert.deepEqual(parseBackupPatch({ enabled: false }), { enabled: false });
  });

  it("due logic: no bundle is due now, then the rhythm governs, catch-up once", () => {
    const daily = DEFAULT_BACKUP_SETTINGS;
    const day = Date.parse("2026-12-15T10:00:00");
    assert.equal(backupDue(daily, null, day), true);
    assert.equal(backupDue({ ...daily, enabled: false }, null, day), false);
    const last = Date.parse("2026-12-15T03:30:00");
    assert.equal(backupDue(daily, last, Date.parse("2026-12-15T23:00:00")), false);
    assert.equal(backupDue(daily, last, Date.parse("2026-12-16T03:31:00")), true);
    // Off for a week: still just due (one bundle), not seven.
    assert.equal(backupDue(daily, last, Date.parse("2026-12-22T10:00:00")), true);
    const every = { ...daily, schedule: "every 24h" };
    assert.equal(backupDue(every, last, last + 23 * 3_600_000), false);
    assert.equal(backupDue(every, last, last + 24 * 3_600_000), true);
  });

  it("round-trips through the synced config and survives unrelated patches", async () => {
    const home = mkdtempSync(join(tmpdir(), "roan-backup-settings-"));
    try {
      const paths = resolvePaths(home);
      await ensurePaths(paths);
      assert.deepEqual((await loadSettings(paths)).backup, DEFAULT_BACKUP_SETTINGS);
      const saved = await saveSettings(paths, { backup: { schedule: "weekly sun 03:30", keep: 4 } });
      assert.equal(saved.backup.schedule, "weekly sun 03:30");
      assert.equal(saved.backup.enabled, true);
      const after = await saveSettings(paths, { model: "another" });
      assert.equal(after.backup.keep, 4);
      assert.equal((await loadSettings(paths)).backup.schedule, "weekly sun 03:30");
      await assert.rejects(saveSettings(paths, { backup: { schedule: "once 2026-12-20 03:30" } }), /must repeat/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("backup runner", () => {
  it("tick makes the first bundle, then waits for the rhythm; manual always works", async () => {
    const home = mkdtempSync(join(tmpdir(), "roan-backup-runner-"));
    const paths = resolvePaths(home);
    await ensurePaths(paths);
    writeFileSync(paths.configFile, JSON.stringify({ model: "m" }), "utf8");
    const store = EventStore.open(paths.database);
    store.append("chain-a", { id: "e1", node: "n", type: "session", data: { id: "s1", title: "T" } });
    const logs: string[] = [];
    const ctx = {
      paths,
      log: (message: string) => logs.push(message),
      settings: { backup: { enabled: true, schedule: "daily 03:30", keep: 2 } },
      session: {
        identity: { nodeId: "node-a", chainId: "chain-a", token: "t", createdAt: "2026-01-01T00:00:00.000Z" },
        store,
      },
      syncTargetHead: null,
      control: null,
      activeTurn: null,
      activeSteer: null,
    } as unknown as DaemonContext;
    try {
      const runner = createBackupRunner(ctx);
      const noon = Date.parse("2026-12-15T12:00:00");
      const first = await runner.tickBackup(noon);
      assert.ok(first !== null);
      assert.equal(listBackups(paths).length, 1);
      // Same day, before the next slot: no second bundle.
      assert.equal(await runner.tickBackup(noon + 3_600_000), null);
      // Next slot passed: due again.
      const second = await runner.tickBackup(Date.parse("2026-12-16T04:00:00"));
      assert.ok(second !== null);
      // Manual ignores the rhythm and retention prunes to keep=2.
      runner.backupNow(Date.parse("2026-12-16T05:00:00"));
      assert.equal(listBackups(paths).length, 2);
      const status = runner.status();
      assert.equal(status.count, 2);
      assert.equal(status.latest?.count, 1);
      assert.match(logs.join("\n"), /backup: wrote .*verified/);
      // Off means off, even with no bundle due logic in play.
      ctx.settings = { ...ctx.settings, backup: { enabled: false, schedule: "daily 03:30", keep: 2 } };
      assert.equal(await runner.tickBackup(Date.parse("2026-12-20T04:00:00")), null);
      assert.equal(listBackups(paths).length, 2);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
