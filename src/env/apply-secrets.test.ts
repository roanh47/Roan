import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { applyEnvSnapshot } from "./apply.js";
import { packEnv } from "./pack.js";

/**
 * Secrets travel with the chain (rules 7 and 9), but an older snapshot that
 * does not mention a token file must not erase the local one: applying such
 * a snapshot left every node without credentials, and the only symptom was
 * a message that never got an answer. Removal is an explicit `null`
 * tombstone; absence keeps the local secret (see preserve-secrets.ts).
 */

async function homeWith(files: Record<string, string>): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "roan-env-secrets-"));
  for (const [relPath, content] of Object.entries(files)) {
    const target = join(home, relPath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return home;
}

async function applyFrom(sourceFiles: Record<string, string>, target: string) {
  const source = await homeWith(sourceFiles);
  try {
    const snapshot = await packEnv({ home: source, chainId: "chain-1", nodeId: "node-peer" });
    return await applyEnvSnapshot(snapshot, { home: target });
  } finally {
    await rm(source, { recursive: true, force: true });
  }
}

async function readJson(home: string, relPath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(home, relPath), "utf8")) as Record<string, unknown>;
}

test("an incoming config without a key keeps the local key", async () => {
  const target = await homeWith({
    "config.json": JSON.stringify({ model: "old", provider: "lmstudio", apiKey: "sk-local-secret" }),
  });
  try {
    await applyFrom(
      { "config.json": JSON.stringify({ model: "remote-model", provider: "lmstudio" }) },
      target,
    );
    const written = await readJson(target, "config.json");
    assert.equal(written["apiKey"], "sk-local-secret", "the device keeps its own key");
    assert.equal(written["model"], "remote-model", "the incoming settings still apply");
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("an incoming config with a key wins: the chain is the source", async () => {
  const target = await homeWith({
    "config.json": JSON.stringify({ model: "old", apiKey: "sk-local" }),
  });
  try {
    await applyFrom({ "config.json": JSON.stringify({ model: "m", apiKey: "sk-from-chain" }) }, target);
    const written = await readJson(target, "config.json");
    // AGENTS rule 7: the config travels with the key, so the chain's copy wins.
    assert.equal(written["apiKey"], "sk-from-chain", "the chain's key reaches the device");
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("an older snapshot missing every token file keeps them all", async () => {
  const target = await homeWith({
    "config.json": JSON.stringify({ model: "old", apiKey: "sk-local" }),
    "providers.json": JSON.stringify({ accounts: [{ id: "a", apiKey: "sk-provider" }], active: "a" }),
    "github.json": JSON.stringify({ token: "ghp-local" }),
    "webhooks.json": JSON.stringify({ outbound: { url: "https://example.test/hook", secret: "wh-local" } }),
    "generate.json": JSON.stringify({ imageBackend: "comfyui", apiKey: "gen-local" }),
    "mcp/tokens/linear.json": JSON.stringify({ token: "lin-local" }),
  });
  try {
    // The older peer knows none of these files; it only changed a note.
    const result = await applyFrom({ "MEMORY.md": "# newer note\n" }, target);
    assert.equal((await readJson(target, "github.json"))["token"], "ghp-local");
    assert.equal((await readJson(target, "generate.json"))["apiKey"], "gen-local");
    assert.equal((await readJson(target, "mcp/tokens/linear.json"))["token"], "lin-local");
    const webhooks = await readJson(target, "webhooks.json");
    assert.equal((webhooks["outbound"] as Record<string, unknown>)["secret"], "wh-local");
    assert.equal(await readFile(join(target, "MEMORY.md"), "utf8"), "# newer note\n");
    for (const kept of ["github.json", "webhooks.json", "generate.json", "providers.json", "config.json"]) {
      assert.ok(!result.removed.includes(kept), `${kept} is kept, not reported removed`);
    }
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("a present file without its secret is filled from the local copy", async () => {
  const target = await homeWith({
    "config.json": JSON.stringify({ apiKey: "sk-local", voice: { ttsApiKey: "tts-local" } }),
    "providers.json": JSON.stringify({ accounts: [{ id: "a", apiKey: "sk-provider" }] }),
    "github.json": JSON.stringify({ token: "ghp-local" }),
    "webhooks.json": JSON.stringify({ outbound: { url: "https://old.test", secret: "wh-local" } }),
    "generate.json": JSON.stringify({ apiKey: "gen-local" }),
    "mcp/tokens/linear.json": JSON.stringify({ token: "lin-local", refreshToken: "lin-refresh" }),
  });
  try {
    await applyFrom(
      {
        "config.json": JSON.stringify({ model: "new", voice: { readAloud: false } }),
        "providers.json": JSON.stringify({ accounts: [{ id: "a", label: "A" }, { id: "b", apiKey: "sk-b" }] }),
        "github.json": JSON.stringify({}),
        "webhooks.json": JSON.stringify({ outbound: { url: "https://new.test/hook" } }),
        "generate.json": JSON.stringify({ model: "gpt-image-1" }),
        "mcp/tokens/linear.json": JSON.stringify({ clientId: "client-1" }),
      },
      target,
    );
    const config = await readJson(target, "config.json");
    assert.equal(config["apiKey"], "sk-local");
    assert.equal((config["voice"] as Record<string, unknown>)["ttsApiKey"], "tts-local");
    assert.equal((config["voice"] as Record<string, unknown>)["readAloud"], false);
    const providers = await readJson(target, "providers.json");
    const accounts = providers["accounts"] as Record<string, unknown>[];
    assert.equal(accounts[0]?.["apiKey"], "sk-provider", "matching account keeps its key");
    assert.equal(accounts[1]?.["apiKey"], "sk-b");
    assert.equal((await readJson(target, "github.json"))["token"], "ghp-local");
    const webhooks = await readJson(target, "webhooks.json");
    assert.equal((webhooks["outbound"] as Record<string, unknown>)["url"], "https://new.test/hook");
    assert.equal((webhooks["outbound"] as Record<string, unknown>)["secret"], "wh-local");
    const generate = await readJson(target, "generate.json");
    assert.equal(generate["model"], "gpt-image-1");
    assert.equal(generate["apiKey"], "gen-local");
    const linear = await readJson(target, "mcp/tokens/linear.json");
    assert.equal(linear["token"], "lin-local");
    assert.equal(linear["refreshToken"], "lin-refresh");
    assert.equal(linear["clientId"], "client-1");
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("an explicit null tombstone removes the secret instead of preserving it", async () => {
  const target = await homeWith({
    "github.json": JSON.stringify({ token: "ghp-local" }),
    "webhooks.json": JSON.stringify({ outbound: { url: "https://example.test", secret: "wh-local" } }),
    "generate.json": JSON.stringify({ apiKey: "gen-local" }),
    "mcp/tokens/linear.json": JSON.stringify({ token: "lin-local" }),
  });
  try {
    await applyFrom(
      {
        "github.json": JSON.stringify({ token: null }),
        "webhooks.json": JSON.stringify({ outbound: { url: "https://example.test", secret: null } }),
        "generate.json": JSON.stringify({ apiKey: null }),
        "mcp/tokens/linear.json": JSON.stringify({ token: null }),
      },
      target,
    );
    assert.equal((await readJson(target, "github.json"))["token"], null);
    const webhooks = await readJson(target, "webhooks.json");
    assert.equal((webhooks["outbound"] as Record<string, unknown>)["secret"], null);
    assert.equal((await readJson(target, "generate.json"))["apiKey"], null);
    assert.equal((await readJson(target, "mcp/tokens/linear.json"))["token"], null);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("token-bearing files land owner-only, even over a loose existing file", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX modes only");
  const files = {
    "config.json": JSON.stringify({ apiKey: "sk-new" }),
    "providers.json": JSON.stringify({ accounts: [] }),
    "github.json": JSON.stringify({ token: "ghp-new" }),
    "webhooks.json": JSON.stringify({ outbound: { secret: "wh-new" } }),
    "generate.json": JSON.stringify({ apiKey: "gen-new" }),
    "mcp/tokens/linear.json": JSON.stringify({ token: "lin-new" }),
  };
  const target = await homeWith(
    Object.fromEntries(Object.keys(files).map((relPath) => [relPath, "{}\n"])),
  );
  try {
    for (const relPath of Object.keys(files)) await chmod(join(target, relPath), 0o644);
    await applyFrom(files, target);
    for (const relPath of Object.keys(files)) {
      const mode = (await stat(join(target, relPath))).mode & 0o777;
      assert.equal(mode, 0o600, `${relPath} is owner-only`);
    }
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("a no-op apply still tightens a loose token file", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX modes only");
  const target = await homeWith({ "github.json": JSON.stringify({ token: "ghp-local" }) });
  try {
    await chmod(join(target, "github.json"), 0o644);
    const snapshot = await packEnv({ home: target, chainId: "chain-1", nodeId: "node-peer" });
    const result = await applyEnvSnapshot(snapshot, { home: target });
    assert.equal(result.applied, false);
    assert.equal((await stat(join(target, "github.json"))).mode & 0o777, 0o600);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test("web.json travels in the env like every other owner setting", async () => {
  const target = await homeWith({});
  try {
    await applyFrom({ "web.json": JSON.stringify({ searchBackend: "searxng" }) }, target);
    assert.equal((await readJson(target, "web.json"))["searchBackend"], "searxng");
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});
