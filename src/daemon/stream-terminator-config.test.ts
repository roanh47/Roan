/**
 * The stream-terminator setting travels like the rest of the provider
 * config (rules 7 and 9): per account in providers.json, copied into
 * config.json for the provider in use, and carried into every adapter
 * config the daemon builds — main, fallback and helper models alike.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { buildAdapter } from "../agent.js";
import { resolvePick } from "./auxiliary.js";
import type { RoanPaths } from "./paths.js";
import { accountStreamTerminator, loadProviders, saveProviders } from "./providers.js";
import { loadSettings, mainProviderConfig } from "./settings.js";
import { saveSettings } from "./settings-write.js";

let home = "";

before(() => {
  home = mkdtempSync(path.join(tmpdir(), "roan-terminator-"));
});

after(() => {
  rmSync(home, { recursive: true, force: true });
});

function pathsAt(name: string): RoanPaths {
  const dir = path.join(home, name);
  mkdirSync(dir, { recursive: true });
  return {
    home: dir,
    secrets: path.join(dir, "secrets"),
    workspace: path.join(dir, "workspace"),
    syncedWorkspace: path.join(dir, "synced-workspace"),
    state: path.join(dir, "state"),
    database: path.join(dir, "state", "chain.db"),
    configFile: path.join(dir, "config.json"),
    identityFile: path.join(dir, "secrets", "identity.json"),
  };
}

describe("streamTerminator in config.json", () => {
  it("defaults to strict and only the exact word lenient opts in", async () => {
    assert.equal((await loadSettings(pathsAt("empty"))).streamTerminator, "strict");

    const lenient = pathsAt("lenient");
    writeFileSync(lenient.configFile, JSON.stringify({ streamTerminator: "lenient" }));
    assert.equal((await loadSettings(lenient)).streamTerminator, "lenient");

    const garbage = pathsAt("garbage");
    writeFileSync(garbage.configFile, JSON.stringify({ streamTerminator: "Lenient" }));
    assert.equal((await loadSettings(garbage)).streamTerminator, "strict");
  });

  it("round-trips through saveSettings, survives unrelated patches, rejects nonsense", async () => {
    const paths = pathsAt("roundtrip");
    const saved = await saveSettings(paths, { streamTerminator: "lenient" });
    assert.equal(saved.streamTerminator, "lenient");
    const afterModel = await saveSettings(paths, { model: "another-model" });
    assert.equal(afterModel.streamTerminator, "lenient");
    await assert.rejects(
      saveSettings(paths, { streamTerminator: "whatever" }),
      /streamTerminator must be strict or lenient/,
    );
  });

  it("mainProviderConfig carries the mode, with a model override", async () => {
    const paths = pathsAt("main-config");
    const settings = await saveSettings(paths, {
      provider: "my-server",
      streamTerminator: "lenient",
    });
    const config = mainProviderConfig(settings, "other-model");
    assert.equal(config.streamTerminator, "lenient");
    assert.equal(config.providerId, "my-server");
    assert.equal(config.model, "other-model");
  });
});

describe("streamTerminator per provider account", () => {
  it("round-trips in providers.json and garbage falls back to strict", async () => {
    const paths = pathsAt("accounts");
    await saveProviders(paths, {
      accounts: [
        {
          id: "a",
          label: "A",
          baseUrl: "http://127.0.0.1:1/v1",
          apiKey: "",
          streamTerminator: "lenient",
        },
        { id: "b", label: "B", baseUrl: "http://127.0.0.1:2/v1", apiKey: "" },
      ],
      active: "a",
    });
    const loaded = await loadProviders(paths);
    assert.equal(accountStreamTerminator(loaded.accounts[0]!), "lenient");
    assert.equal(accountStreamTerminator(loaded.accounts[1]!), "strict");

    const garbage = pathsAt("accounts-garbage");
    writeFileSync(
      path.join(garbage.home, "providers.json"),
      JSON.stringify({
        accounts: [
          { id: "a", label: "A", baseUrl: "http://x/v1", apiKey: "", streamTerminator: "yes" },
        ],
        active: null,
      }),
    );
    const loadedGarbage = await loadProviders(garbage);
    assert.equal(accountStreamTerminator(loadedGarbage.accounts[0]!), "strict");
  });

  it("a helper/fallback pick on another account brings that account's mode", () => {
    const main = {
      baseUrl: "http://main/v1",
      apiKey: "",
      model: "main-model",
      providerId: "main",
      streamTerminator: "strict" as const,
    };
    const accounts = [
      { id: "other", baseUrl: "http://other/v1", apiKey: "", streamTerminator: "lenient" as const },
    ];
    const picked = resolvePick({ provider: "other", model: "m" }, main, accounts);
    assert.equal(picked?.streamTerminator, "lenient");
    const sameProvider = resolvePick({ provider: "", model: "m" }, main, accounts);
    assert.equal(sameProvider?.streamTerminator, "strict");
  });

  it("buildAdapter passes the mode through for a custom provider id", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })) as typeof fetch;
    try {
      const answer = await buildAdapter({
        baseUrl: "http://127.0.0.1:9/v1",
        apiKey: "",
        model: "m",
        providerId: "my-custom-server",
        streamTerminator: "lenient",
      }).send([{ role: "user", content: "hi" }]);
      assert.equal(answer.message.content, "hello");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
