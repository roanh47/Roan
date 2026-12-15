/**
 * Restore walking: export the chain through the frame the app sends, move the
 * chain on, then restore the backup through its frame and read the restored
 * database back from disk. The current chain must be parked, not lost.
 * Session import lands as a new conversation in the live chain.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { EventStore } from "../src/chain/store.js";
import { loadIdentity } from "../src/daemon/identity.js";
import { startWalkingDaemon, CHAIN } from "./walking-harness.js";

test("export -> chain moves on -> restore parks current and brings the backup back", async () => {
  const daemon = await startWalkingDaemon();
  try {
    daemon.seed("session", { id: "s1", title: "Before" });
    daemon.seed("message", { text: "in the backup", session: "s1" });

    const exported = await daemon.request<{ ok: boolean; path: string; count: number }>("export", {
      what: "chain",
    });
    assert.equal(exported.ok, true);
    assert.equal(exported.count, 2);

    daemon.seed("message", { text: "after the backup", session: "s1" });

    // No confirm, no restore.
    const refused = await daemon.request<{ ok: boolean; error: string }>("restore_backup", {
      path: exported.path,
    });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /confirm/);

    const restored = await daemon.request<{
      ok: boolean;
      imported: number;
      chainId: string;
      parkedBackup: string | null;
    }>("restore_backup", { path: exported.path, confirm: true });
    assert.equal(restored.ok, true);
    assert.equal(restored.imported, 2);
    assert.equal(restored.chainId, CHAIN);
    assert.ok(restored.parkedBackup !== null && existsSync(restored.parkedBackup));

    // The restored chain is on disk under the backup's chain id, without the
    // message that came after the backup; the identity names it too.
    const store = EventStore.open(daemon.paths.database);
    try {
      const texts = store
        .read(CHAIN, 1, 100)
        .map((event) => (event.data as { text?: unknown } | null)?.text)
        .filter((text): text is string => typeof text === "string");
      assert.deepEqual(texts, ["in the backup"]);
    } finally {
      store.close();
    }
    assert.equal((await loadIdentity(daemon.paths))?.chainId, CHAIN);
  } finally {
    await daemon.close();
  }
});

test("import_session brings an exported conversation in as a new chat", async () => {
  const daemon = await startWalkingDaemon();
  try {
    const markdown = ["# Old chat", "", "## Owner", "", "question?", "", "## Roan", "", "answer.", ""].join("\n");
    const imported = await daemon.request<{ ok: boolean; title: string; messages: number; session: string }>(
      "import_session",
      { text: markdown },
    );
    assert.equal(imported.ok, true);
    assert.equal(imported.title, "Old chat");
    assert.equal(imported.messages, 2);
    const landed = daemon.events().filter(
      (event) => (event.data as { session?: unknown } | null)?.session === imported.session,
    );
    assert.deepEqual(landed.map((event) => event.type), ["message", "assistant"]);

    const refused = await daemon.request<{ ok: boolean; error: string }>("import_session", {
      text: "just some prose",
    });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /no conversation turns/);
  } finally {
    await daemon.close();
  }
});
