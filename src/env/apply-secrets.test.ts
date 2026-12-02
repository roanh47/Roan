import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { applyEnvSnapshot } from "./apply.js";
import { hashEnvEntries, packEnv } from "./pack.js";
import type { EnvEntry } from "./types.js";

/**
 * Secrets belong to a device. An incoming config without a key must not erase
 * the local one: applying such a snapshot left every node without provider
 * credentials, and the only symptom was a message that never got an answer.
 */
test("an incoming config without a key keeps the local key", async () => {
  const source = await mkdtemp(join(tmpdir(), "roan-env-nokey-"));
  const target = await mkdtemp(join(tmpdir(), "roan-env-key-"));
  try {
    await writeFile(join(source, "config.json"), JSON.stringify({ model: "remote-model", provider: "lmstudio" }), "utf8");
    await writeFile(
      join(target, "config.json"),
      JSON.stringify({ model: "old", provider: "lmstudio", apiKey: "sk-local-secret" }),
      "utf8",
    );

    const snapshot = await packEnv({ home: source, chainId: "chain-1", nodeId: "node-peer" });
    await applyEnvSnapshot(snapshot, { home: target });

    const written = JSON.parse(await readFile(join(target, "config.json"), "utf8")) as Record<string, unknown>;
    assert.equal(written["apiKey"], "sk-local-secret", "the device keeps its own key");
    assert.equal(written["model"], "remote-model", "the incoming settings still apply");
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  }
});

test("an incoming config with a key wins: the chain is the source", async () => {
  const source = await mkdtemp(join(tmpdir(), "roan-env-keysrc-"));
  const target = await mkdtemp(join(tmpdir(), "roan-env-keydst-"));
  try {
    await writeFile(join(source, "config.json"), JSON.stringify({ model: "m", apiKey: "sk-from-chain" }), "utf8");
    await writeFile(join(target, "config.json"), JSON.stringify({ model: "old", apiKey: "sk-local" }), "utf8");

    const snapshot = await packEnv({ home: source, chainId: "chain-1", nodeId: "node-peer" });
    await applyEnvSnapshot(snapshot, { home: target });

    const written = JSON.parse(await readFile(join(target, "config.json"), "utf8")) as Record<string, unknown>;
    // AGENTS rule 7: the config travels with the key, so the chain's copy wins.
    assert.equal(written["apiKey"], "sk-from-chain", "the chain's key reaches the device");
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  }
});
