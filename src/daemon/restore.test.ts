import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { exportChain } from "../chain/export.js";
import { EventStore } from "../chain/store.js";
import { loadIdentity, saveIdentity } from "./identity.js";
import { ensurePaths, resolvePaths } from "./paths.js";
import { restoreChainBackup } from "./restore.js";

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "roan-restore-"));
  try {
    await run(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("restoreChainBackup", () => {
  it("export -> wipe -> restore round-trips, parking the chain it replaced", async () => {
    await withHome(async (home) => {
      const paths = resolvePaths(home);
      await ensurePaths(paths);
      const identity = { nodeId: "node-a", chainId: "chain-original", token: "token-a", createdAt: "2026-01-01T00:00:00.000Z" };
      await saveIdentity(paths, identity);
      const store = EventStore.open(paths.database);
      store.append("chain-original", { id: "e1", node: "node-a", type: "session", data: { id: "s1", title: "Kept" } });
      store.append("chain-original", { id: "e2", node: "node-a", type: "message", data: { text: "remember this", session: "s1" } });
      const backup = join(home, "backup.jsonl");
      assert.equal(exportChain(store, "chain-original", backup).count, 2);

      // The chain moves on after the backup; restore must park that state.
      store.append("chain-original", { id: "e3", node: "node-a", type: "message", data: { text: "after backup", session: "s1" } });
      const result = await restoreChainBackup(paths, backup, { store, identity });
      store.close();

      assert.equal(result.chainId, "chain-original");
      assert.equal(result.imported, 2);
      assert.ok(result.parkedBackup !== null && existsSync(result.parkedBackup));
      assert.match(readFileSync(result.parkedBackup as string, "utf8"), /after backup/);
      assert.ok(result.parkedIdentity !== null && existsSync(result.parkedIdentity));
      assert.ok(result.parkedDatabase !== null && existsSync(result.parkedDatabase));

      const restored = EventStore.open(paths.database);
      try {
        const events = restored.read("chain-original", 1, 100);
        assert.deepEqual(events.map((event) => event.id), ["e1", "e2"]);
      } finally {
        restored.close();
      }
      // Same chain: node and token survive, so peers can rejoin this device.
      const after = await loadIdentity(paths);
      assert.equal(after?.nodeId, "node-a");
      assert.equal(after?.chainId, "chain-original");
      assert.equal(after?.token, "token-a");
    });
  });

  it("refuses a malformed or empty backup before anything moves", async () => {
    await withHome(async (home) => {
      const paths = resolvePaths(home);
      await ensurePaths(paths);
      const identity = { nodeId: "node-a", chainId: "chain-live", token: "token-a", createdAt: "2026-01-01T00:00:00.000Z" };
      await saveIdentity(paths, identity);
      const store = EventStore.open(paths.database);
      store.append("chain-live", { id: "e1", node: "node-a", type: "message", data: { text: "live" } });

      const bad = join(home, "bad.jsonl");
      writeFileSync(bad, `${JSON.stringify({ id: "x", node: "n", ts: 1, type: "message", data: {} })}\nnot json\n`);
      await assert.rejects(restoreChainBackup(paths, bad, { store, identity }), /line 2/);

      const empty = join(home, "empty.jsonl");
      writeFileSync(empty, "");
      await assert.rejects(restoreChainBackup(paths, empty, { store, identity }), /no events/);

      await assert.rejects(restoreChainBackup(paths, join(home, "missing.jsonl"), { store, identity }), /no backup file/);

      // Nothing moved: identity and chain are exactly as they were.
      assert.equal((await loadIdentity(paths))?.chainId, "chain-live");
      assert.equal(store.head("chain-live"), 1);
      store.close();
    });
  });

  it("restoring another chain mints a fresh token and keeps this node id", async () => {
    await withHome(async (home) => {
      const paths = resolvePaths(home);
      await ensurePaths(paths);
      const identity = { nodeId: "node-a", chainId: "chain-live", token: "token-live", createdAt: "2026-01-01T00:00:00.000Z" };
      await saveIdentity(paths, identity);
      const store = EventStore.open(paths.database);
      store.append("chain-live", { id: "e1", node: "node-a", type: "message", data: { text: "live" } });
      const backup = join(home, "other.jsonl");
      writeFileSync(
        backup,
        `${JSON.stringify({ v: 1, chain: "chain-other", seq: 1, id: "o1", node: "node-b", ts: 5, type: "message", data: { text: "theirs" } })}\n`,
      );
      const result = await restoreChainBackup(paths, backup, { store, identity });
      store.close();
      assert.equal(result.chainId, "chain-other");
      const after = await loadIdentity(paths);
      assert.equal(after?.nodeId, "node-a");
      assert.equal(after?.chainId, "chain-other");
      assert.notEqual(after?.token, "token-live");
    });
  });
});
