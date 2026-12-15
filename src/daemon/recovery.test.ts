import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { exportChain } from "../chain/export.js";
import { EventStore } from "../chain/store.js";
import { createBackupBundle } from "./backup-bundle.js";
import { writeExportManifest } from "./backup-verify.js";
import { saveIdentity, type Identity } from "./identity.js";
import { ensurePaths, resolvePaths, type RoanPaths } from "./paths.js";
import { openStoreWithRecovery, sweepPartialWrites } from "./recovery.js";
import { recoverConfig } from "./recovery-config.js";
import { loadSettings } from "./settings.js";

const IDENTITY: Identity = {
  nodeId: "node-a",
  chainId: "chain-a",
  token: "token-a",
  createdAt: "2026-01-01T00:00:00.000Z",
};

interface Fixture {
  paths: RoanPaths;
  logs: string[];
  bundle: string;
}

async function fixture(run: (fx: Fixture) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "roan-recovery-"));
  const paths = resolvePaths(home);
  await ensurePaths(paths);
  await saveIdentity(paths, IDENTITY);
  writeFileSync(paths.configFile, JSON.stringify({ model: "kept-model" }), "utf8");
  const store = EventStore.open(paths.database);
  store.append("chain-a", { id: "e1", node: "node-a", type: "session", data: { id: "s1", title: "Kept" } });
  store.append("chain-a", { id: "e2", node: "node-a", type: "message", data: { text: "remember", session: "s1" } });
  const bundle = createBackupBundle(paths, store, "chain-a").path;
  store.close();
  try {
    await run({ paths, logs: [], bundle });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function quarantined(paths: RoanPaths): string[] {
  const dir = join(paths.state, "quarantine");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((stamp) => readdirSync(join(dir, stamp)));
}

describe("chain.db recovery", () => {
  it("a healthy store opens untouched", async () => {
    await fixture(async ({ paths, logs }) => {
      const { store, report } = openStoreWithRecovery(paths, IDENTITY, (m) => logs.push(m));
      assert.equal(store.head("chain-a"), 2);
      assert.equal(report.recoveredChainFrom, null);
      store.close();
      assert.deepEqual(quarantined(paths), []);
    });
  });

  it("garbage chain.db is quarantined and recovered from the verified bundle", async () => {
    await fixture(async ({ paths, logs, bundle }) => {
      writeFileSync(paths.database, "this is not sqlite at all, just torn bytes........", "utf8");
      rmSync(`${paths.database}-wal`, { force: true });
      rmSync(`${paths.database}-shm`, { force: true });
      const { store, report } = openStoreWithRecovery(paths, IDENTITY, (m) => logs.push(m));
      assert.deepEqual(store.read("chain-a", 1, 10).map((event) => event.id), ["e1", "e2"]);
      store.close();
      assert.equal(report.recoveredChainFrom, bundle);
      assert.ok(quarantined(paths).some((name) => name.startsWith("chain.db")));
      assert.match(logs.join("\n"), /restored from verified backup/);
    });
  });

  it("truncated chain.db recovers; without a backup it refuses, never empty", async () => {
    await fixture(async ({ paths, logs, bundle }) => {
      truncateSync(paths.database, Math.floor(statSync(paths.database).size / 2));
      const { store } = openStoreWithRecovery(paths, IDENTITY, (m) => logs.push(m));
      assert.equal(store.head("chain-a"), 2);
      store.close();
      assert.ok(existsSync(bundle));
    });
    await fixture(async ({ paths, logs, bundle }) => {
      rmSync(bundle, { recursive: true, force: true });
      writeFileSync(paths.database, "garbagegarbagegarbage", "utf8");
      assert.throws(
        () => openStoreWithRecovery(paths, IDENTITY, (m) => logs.push(m)),
        /will not start on an empty chain.*rejoin from a peer invite/s,
      );
      assert.ok(quarantined(paths).some((name) => name.startsWith("chain.db")));
      // And again: the missing db under the same identity still refuses.
      assert.throws(() => openStoreWithRecovery(paths, IDENTITY, () => undefined), /chain\.db is missing/);
    });
  });

  it("missing or zero-byte chain.db under an identity recovers from backup", async () => {
    await fixture(async ({ paths, logs }) => {
      rmSync(paths.database);
      rmSync(`${paths.database}-wal`, { force: true });
      rmSync(`${paths.database}-shm`, { force: true });
      const { store } = openStoreWithRecovery(paths, IDENTITY, (m) => logs.push(m));
      assert.equal(store.head("chain-a"), 2);
      store.close();
    });
    await fixture(async ({ paths, logs }) => {
      writeFileSync(paths.database, "", "utf8");
      const { store } = openStoreWithRecovery(paths, IDENTITY, (m) => logs.push(m));
      assert.equal(store.head("chain-a"), 2);
      store.close();
      assert.ok(quarantined(paths).length > 0);
    });
  });

  it("a manifested export is a recovery source when no bundle exists", async () => {
    await fixture(async ({ paths, logs, bundle }) => {
      const store = EventStore.open(paths.database);
      const exported = join(paths.home, "exports", "chain-x.jsonl");
      exportChain(store, "chain-a", exported);
      writeExportManifest(exported, "chain-a");
      store.close();
      rmSync(bundle, { recursive: true, force: true });
      writeFileSync(paths.database, "torn", "utf8");
      const recovered = openStoreWithRecovery(paths, IDENTITY, (m) => logs.push(m));
      assert.equal(recovered.store.head("chain-a"), 2);
      assert.equal(recovered.report.recoveredChainFrom, exported);
      recovered.store.close();
    });
  });
});

describe("config recovery", () => {
  it("corrupt config is quarantined and restored from the chain env snapshot", async () => {
    await fixture(async ({ paths, logs }) => {
      const store = EventStore.open(paths.database);
      const configText = JSON.stringify({ model: "from-chain" });
      const { createHash } = await import("node:crypto");
      store.append("chain-a", {
        id: "env-1",
        node: "node-a",
        type: "env",
        data: {
          snapshot: {
            entries: [
              {
                path: "config.json",
                kind: "file",
                sha256: createHash("sha256").update(configText).digest("hex"),
                size: configText.length,
                encoding: "utf8",
                content: configText,
              },
            ],
          },
        },
      });
      writeFileSync(paths.configFile, '{"model": "truncat', "utf8");
      const report = recoverConfig(paths, store, IDENTITY, (m) => logs.push(m));
      assert.equal(report.recoveredConfigFrom, "chain env snapshot");
      assert.match(readFileSync(paths.configFile, "utf8"), /from-chain/);
      assert.ok(quarantined(paths).some((name) => name.startsWith("config.json")));
      store.close();
    });
  });

  it("corrupt config falls back to the bundle, and refuses with no source", async () => {
    await fixture(async ({ paths, logs, bundle }) => {
      const store = EventStore.open(paths.database);
      writeFileSync(paths.configFile, "not json", "utf8");
      const report = recoverConfig(paths, store, IDENTITY, (m) => logs.push(m));
      assert.equal(report.recoveredConfigFrom, bundle);
      assert.match(readFileSync(paths.configFile, "utf8"), /kept-model/);
      store.close();
    });
    await fixture(async ({ paths, logs, bundle }) => {
      rmSync(bundle, { recursive: true, force: true });
      const store = EventStore.open(paths.database);
      writeFileSync(paths.configFile, "not json", "utf8");
      assert.throws(
        () => recoverConfig(paths, store, IDENTITY, (m) => logs.push(m)),
        /config\.json is corrupt/,
      );
      // Quarantined, and no default config was invented in its place.
      assert.equal(existsSync(paths.configFile), false);
      assert.ok(quarantined(paths).some((name) => name.startsWith("config.json")));
      store.close();
    });
  });

  it("loadSettings refuses a corrupt config instead of returning defaults", async () => {
    await fixture(async ({ paths }) => {
      writeFileSync(paths.configFile, '{"model":', "utf8");
      await assert.rejects(loadSettings(paths), /not valid JSON.*not replaced with defaults/s);
      writeFileSync(paths.configFile, '"just a string"', "utf8");
      await assert.rejects(loadSettings(paths), /not a JSON object/);
      rmSync(paths.configFile);
      assert.equal((await loadSettings(paths)).model, "local-model");
    });
  });
});

describe("partial writes", () => {
  it("temp files from atomic writes are quarantined, real files untouched", async () => {
    await fixture(async ({ paths, logs }) => {
      writeFileSync(join(paths.home, ".config.json.1234.abcdef.tmp"), "half", "utf8");
      writeFileSync(join(paths.home, "backups", ".2026-12-15.1234.tmp"), "half", "utf8");
      const moved = sweepPartialWrites(paths, (m) => logs.push(m));
      assert.equal(moved.length, 2);
      assert.equal(existsSync(join(paths.home, ".config.json.1234.abcdef.tmp")), false);
      assert.ok(existsSync(paths.configFile));
      assert.match(logs.join("\n"), /quarantined partial write/);
    });
  });
});
