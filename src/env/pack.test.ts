import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { collectEnvEntries, sha256Hex } from "./pack.js";
import { parseEnvSnapshot } from "./snapshot.js";

test("the provider key travels in the env snapshot", async () => {
  const home = await mkdtemp(join(tmpdir(), "roan-env-"));
  try {
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "config.json"),
      JSON.stringify({ baseUrl: "http://127.0.0.1:1234/v1", model: "m", provider: "lmstudio", apiKey: "sk-very-secret" }),
      "utf8",
    );
    const entries = await collectEnvEntries({ home });
    const config = entries.find((entry) => entry.path === "config.json");
    assert.ok(config !== undefined, "config.json should travel");
    const text = typeof config.content === "string" ? config.content : "";
    // AGENTS rule 7: the config travels with the key, or a joining device
    // cannot answer. The key is not logged anywhere else.
    assert.equal(text.includes("sk-very-secret"), true, "the key must travel with the config");
    const parsed = JSON.parse(text) as Record<string, unknown>;
    assert.equal(parsed["apiKey"], "sk-very-secret");
    assert.equal(parsed["model"], "m");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("secrets, state and the local workspace never enter the env snapshot", async () => {
  // Rule 7/9 re-walk (round 7): the key in config.json travels (above),
  // but the per-device mechanism must not — a snapshot carrying the
  // control token or chain.db would erase the device distinction.
  const home = await mkdtemp(join(tmpdir(), "roan-env-"));
  try {
    await writeFile(join(home, "config.json"), JSON.stringify({ model: "m" }), "utf8");
    for (const dir of ["secrets", "state", "workspace", "synced-workspace"]) {
      await mkdir(join(home, dir), { recursive: true });
    }
    await writeFile(join(home, "secrets", "control-token"), "device-secret", "utf8");
    await writeFile(join(home, "secrets", "identity.json"), "{}", "utf8");
    await writeFile(join(home, "state", "chain.db"), "db-bytes", "utf8");
    await writeFile(join(home, "workspace", "note.md"), "local only", "utf8");
    await writeFile(join(home, "synced-workspace", "shared.md"), "travels as events", "utf8");
    const entries = await collectEnvEntries({ home });
    const paths = entries.map((entry) => entry.path);
    assert.ok(paths.includes("config.json"), "the synced config travels");
    for (const banned of ["secrets/", "state/", "workspace/", "synced-workspace/"]) {
      assert.ok(
        !paths.some((path) => path.startsWith(banned)),
        `${banned} must never be packed, got ${paths.join(", ")}`,
      );
    }
    assert.ok(!JSON.stringify(entries).includes("device-secret"));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a snapshot over the entry or total-byte cap is refused whole", () => {
  const entry = (path: string) => ({
    path, kind: "file", sha256: sha256Hex(Buffer.from("x")), size: 1,
    encoding: "utf8", content: "x",
  });
  const snapshot = {
    version: 1, chainId: "c", nodeId: "n", createdAt: new Date().toISOString(),
    hash: "0".repeat(64),
    entries: [entry("memory/a.md"), entry("memory/b.md"), entry("memory/c.md")],
  };
  assert.throws(
    () => parseEnvSnapshot(snapshot, { verifyHash: false, maxEntries: 2 }),
    /entries \(limit 2\)/,
  );
  assert.throws(
    () => parseEnvSnapshot(snapshot, { verifyHash: false, maxTotalBytes: 2 }),
    /bytes \(limit 2\)/,
  );
});
