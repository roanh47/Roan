import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { exportChain } from "../chain/export.js";
import { EventStore } from "../chain/store.js";
import {
  createBackupBundle,
  latestVerifiedBackup,
  listBackups,
  pruneBackups,
} from "./backup-bundle.js";
import { verifyBackup, writeExportManifest } from "./backup-verify.js";
import { ensurePaths, resolvePaths, type RoanPaths } from "./paths.js";
import { restoreChainBackup } from "./restore.js";
import { loadIdentity, saveIdentity } from "./identity.js";

async function withHome(run: (paths: RoanPaths, store: EventStore) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "roan-backup-"));
  const paths = resolvePaths(home);
  await ensurePaths(paths);
  writeFileSync(paths.configFile, JSON.stringify({ model: "kept-model", provider: "lmstudio" }), "utf8");
  const store = EventStore.open(paths.database);
  store.append("chain-a", { id: "e1", node: "node-a", type: "session", data: { id: "s1", title: "Kept" } });
  store.append("chain-a", { id: "e2", node: "node-a", type: "message", data: { text: "remember", session: "s1" } });
  try {
    await run(paths, store);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

describe("backup bundles", () => {
  it("creates a verified bundle of chain + config, owner-only", async () => {
    await withHome(async (paths, store) => {
      const info = createBackupBundle(paths, store, "chain-a", Date.parse("2026-12-15T03:30:00Z"));
      assert.equal(info.count, 2);
      assert.equal(info.head, 2);
      assert.equal(info.sessions, 1);
      const verified = verifyBackup(info.path);
      assert.equal(verified.kind, "bundle");
      assert.equal(verified.chainId, "chain-a");
      assert.ok(verified.configPath !== null);
      assert.equal(statSync(info.path).mode & 0o777, 0o700);
      assert.equal(statSync(join(info.path, "config.json")).mode & 0o777, 0o600);
      assert.equal(statSync(join(info.path, "chain.jsonl")).mode & 0o777, 0o600);
      assert.deepEqual(listBackups(paths).map((entry) => entry.path), [info.path]);
    });
  });

  it("refuses a bundle whose chain, config or manifest was changed", async () => {
    await withHome(async (paths, store) => {
      const info = createBackupBundle(paths, store, "chain-a");
      appendFileSync(join(info.path, "chain.jsonl"), "\n");
      assert.throws(() => verifyBackup(info.path), /bytes|checksum/);

      const second = createBackupBundle(paths, store, "chain-a", Date.now() + 1000);
      writeFileSync(join(second.path, "config.json"), JSON.stringify({ model: "swapped" }), "utf8");
      assert.throws(() => verifyBackup(second.path), /bytes|checksum/);

      const third = createBackupBundle(paths, store, "chain-a", Date.now() + 2000);
      const manifestPath = join(third.path, "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      manifest["count"] = 99;
      writeFileSync(manifestPath, JSON.stringify(manifest), "utf8");
      assert.throws(() => verifyBackup(third.path), /manifest says 99/);

      // The corrupt ones are skipped, never trusted, by recovery lookup.
      assert.equal(latestVerifiedBackup(paths, "chain-a"), null);
    });
  });

  it("verifies a chain export through its sidecar, and a legacy export structurally", async () => {
    await withHome(async (paths, store) => {
      const exported = join(paths.home, "exports", "chain.jsonl");
      exportChain(store, "chain-a", exported);
      assert.equal(verifyBackup(exported).kind, "legacy");
      const sidecar = writeExportManifest(exported, "chain-a");
      assert.ok(existsSync(sidecar));
      const verified = verifyBackup(exported);
      assert.equal(verified.kind, "export");
      assert.equal(verified.sessions, 1);
      appendFileSync(exported, `${JSON.stringify({ v: 1, chain: "chain-a", seq: 3, id: "e3", node: "n", ts: 1, type: "message", data: {} })}\n`);
      assert.throws(() => verifyBackup(exported), /bytes|checksum|manifest says/);
    });
  });

  it("prunes only old bundles, keeping the newest", async () => {
    await withHome(async (paths, store) => {
      const base = Date.parse("2026-12-10T03:30:00Z");
      const made = [0, 1, 2].map((day) => createBackupBundle(paths, store, "chain-a", base + day * 86_400_000));
      const removed = pruneBackups(paths, 2);
      assert.deepEqual(removed, [made[0]?.path]);
      assert.equal(listBackups(paths).length, 2);
      assert.ok(existsSync(made[2]?.path ?? ""));
    });
  });

  it("restore from a bundle brings chain, sessions and config back, parking the current config", async () => {
    await withHome(async (paths, store) => {
      const identity = { nodeId: "node-a", chainId: "chain-a", token: "token-a", createdAt: "2026-01-01T00:00:00.000Z" };
      await saveIdentity(paths, identity);
      const info = createBackupBundle(paths, store, "chain-a");
      // Life moves on: another message, another model.
      store.append("chain-a", { id: "e3", node: "node-a", type: "message", data: { text: "later", session: "s1" } });
      writeFileSync(paths.configFile, JSON.stringify({ model: "later-model" }), "utf8");

      const result = await restoreChainBackup(paths, info.path, { store, identity });
      assert.equal(result.verifiedKind, "bundle");
      assert.equal(result.configRestored, true);
      assert.equal(result.sessions, 1);
      assert.ok(result.parkedConfig !== null && existsSync(result.parkedConfig));
      assert.match(readFileSync(result.parkedConfig as string, "utf8"), /later-model/);
      assert.match(readFileSync(paths.configFile, "utf8"), /kept-model/);
      const restored = EventStore.open(paths.database);
      try {
        assert.deepEqual(restored.read("chain-a", 1, 100).map((event) => event.id), ["e1", "e2"]);
      } finally {
        restored.close();
      }
      assert.equal((await loadIdentity(paths))?.chainId, "chain-a");
    });
  });

  it("a tampered bundle refuses before anything moves", async () => {
    await withHome(async (paths, store) => {
      const identity = { nodeId: "node-a", chainId: "chain-a", token: "token-a", createdAt: "2026-01-01T00:00:00.000Z" };
      await saveIdentity(paths, identity);
      const info = createBackupBundle(paths, store, "chain-a");
      appendFileSync(join(info.path, "config.json"), " ");
      await assert.rejects(restoreChainBackup(paths, info.path, { store, identity }), /bytes|checksum/);
      assert.equal(store.head("chain-a"), 2);
      assert.equal((await loadIdentity(paths))?.chainId, "chain-a");
      assert.match(readFileSync(paths.configFile, "utf8"), /kept-model/);
    });
  });
});
