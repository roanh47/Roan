import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { RoanPaths } from "./paths.js";
import { loadSettings, modelConfigured, type ThemeSetting } from "./settings.js";
import { saveSettings } from "./settings-write.js";

let home = "";

before(() => {
  home = mkdtempSync(path.join(tmpdir(), "roan-settings-"));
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

describe("access.fullDisk setting", () => {
  it("defaults to off when there is no config", async () => {
    const settings = await loadSettings(pathsAt("empty"));
    assert.equal(settings.access.fullDisk, false);
  });

  it("reads a boolean true and ignores a string that looks like one", async () => {
    const on = pathsAt("on");
    writeFileSync(on.configFile, JSON.stringify({ access: { fullDisk: true } }));
    assert.equal((await loadSettings(on)).access.fullDisk, true);

    const stringly = pathsAt("stringly");
    writeFileSync(stringly.configFile, JSON.stringify({ access: { fullDisk: "true" } }));
    assert.equal((await loadSettings(stringly)).access.fullDisk, false);

    const numeric = pathsAt("numeric");
    writeFileSync(numeric.configFile, JSON.stringify({ access: { fullDisk: 1 } }));
    assert.equal((await loadSettings(numeric)).access.fullDisk, false);
  });

  it("survives a hand-edited config whose access field is nonsense", async () => {
    const paths = pathsAt("nonsense");
    writeFileSync(paths.configFile, JSON.stringify({ access: "yes please" }));
    assert.equal((await loadSettings(paths)).access.fullDisk, false);
  });

  it("round-trips through saveSettings and is not reset by an unrelated patch", async () => {
    const paths = pathsAt("roundtrip");
    const saved = await saveSettings(paths, { access: { fullDisk: true } });
    assert.equal(saved.access.fullDisk, true);

    const afterModel = await saveSettings(paths, { model: "another-model" });
    assert.equal(afterModel.access.fullDisk, true);
    assert.equal(afterModel.model, "another-model");

    const onDisk = JSON.parse(readFileSync(paths.configFile, "utf8")) as {
      access?: { fullDisk?: boolean };
    };
    assert.equal(onDisk.access?.fullDisk, true);
  });

  it("can turn the capability back off", async () => {
    const paths = pathsAt("off-again");
    await saveSettings(paths, { access: { fullDisk: true } });
    const off = await saveSettings(paths, { access: { fullDisk: false } });
    assert.equal(off.access.fullDisk, false);
  });

  it("rejects a non-boolean or unknown access key", async () => {
    const paths = pathsAt("reject");
    await assert.rejects(saveSettings(paths, { access: { fullDisk: "yes" } }), /must be a boolean/);
    await assert.rejects(saveSettings(paths, { access: { everything: true } }), /unknown access setting/);
    await assert.rejects(saveSettings(paths, { access: true }), /must be an object/);
  });
});

describe("theme", () => {
  it("defaults to system, saves a choice, and refuses a typo", async () => {
    const paths = pathsAt("theme");
    assert.equal((await loadSettings(paths)).theme, "system");

    const saved = await saveSettings(paths, { theme: "light" });
    assert.equal(saved.theme, "light");
    assert.equal((await loadSettings(paths)).theme, "light");

    await assert.rejects(saveSettings(paths, { theme: "dunkel" }), /dark, light or system/);
    // A hand-edited bad value falls back instead of reaching the app.
    const raw = JSON.parse(readFileSync(paths.configFile, "utf8")) as Record<string, unknown>;
    raw["theme"] = "neon";
    writeFileSync(paths.configFile, JSON.stringify(raw), "utf8");
    assert.equal((await loadSettings(paths)).theme, "system");
    // The type is exported so the daemon and the settings writer agree.
    const agreed: ThemeSetting = "system";
    assert.equal(agreed, "system");
  });
});

describe("appearance: text size and accent", () => {
  it("default to normal text and the green accent, and round-trip", async () => {
    const paths = pathsAt("appearance");
    const before = await loadSettings(paths);
    assert.equal(before.fontSize, "normal");
    assert.equal(before.accent, "green");

    const saved = await saveSettings(paths, { fontSize: "large", accent: "blue" });
    assert.equal(saved.fontSize, "large");
    assert.equal(saved.accent, "blue");
    assert.equal((await loadSettings(paths)).fontSize, "large");
    assert.equal((await loadSettings(paths)).accent, "blue");
  });

  it("refuses values outside the closed sets, and a hand-edited config falls back", async () => {
    const paths = pathsAt("appearance-bad");
    await assert.rejects(saveSettings(paths, { fontSize: "huge" }), /small, normal, large or xlarge/);
    await assert.rejects(saveSettings(paths, { accent: "neon" }), /green, blue, purple, orange or rose/);
    writeFileSync(paths.configFile, JSON.stringify({ fontSize: 42, accent: null }));
    const settings = await loadSettings(paths);
    assert.equal(settings.fontSize, "normal");
    assert.equal(settings.accent, "green");
  });
});

describe("roleModels", () => {
  it("defaults to no pins and round-trips through saveSettings", async () => {
    const paths = pathsAt("roles");
    assert.deepEqual((await loadSettings(paths)).roleModels, {});
    const saved = await saveSettings(paths, { roleModels: { planner: "opus", side: "haiku" } });
    assert.deepEqual(saved.roleModels, { planner: "opus", side: "haiku" });
    const afterModel = await saveSettings(paths, { model: "another-model" });
    assert.deepEqual(afterModel.roleModels, { planner: "opus", side: "haiku" });
    assert.deepEqual((await loadSettings(paths)).roleModels, { planner: "opus", side: "haiku" });
  });

  it("drops malformed pins from a hand-edited config instead of trusting them", async () => {
    const paths = pathsAt("roles-nonsense");
    writeFileSync(
      paths.configFile,
      JSON.stringify({ roleModels: { planner: " opus ", executor: 7, reviewer: "x" } }),
    );
    assert.deepEqual((await loadSettings(paths)).roleModels, { planner: "opus" });
  });
});

describe("platform switches", () => {
  it("notifications default on, autostart defaults off", async () => {
    const settings = await loadSettings(pathsAt("platform-empty"));
    assert.equal(settings.notifications, true);
    assert.equal(settings.autostart, false);
  });

  it("only a literal false turns notifications off, only true turns autostart on", async () => {
    const paths = pathsAt("platform-literal");
    writeFileSync(paths.configFile, JSON.stringify({ notifications: "false", autostart: "true" }));
    const settings = await loadSettings(paths);
    assert.equal(settings.notifications, true);
    assert.equal(settings.autostart, false);
  });

  it("both round-trip through saveSettings and refuse non-booleans", async () => {
    const paths = pathsAt("platform-save");
    const saved = await saveSettings(paths, { notifications: false, autostart: true });
    assert.equal(saved.notifications, false);
    assert.equal(saved.autostart, true);
    await assert.rejects(() => saveSettings(paths, { notifications: "no" } as never), /must be a boolean/);
  });
});

describe("voice and tool rate limit settings", () => {
  it("default to voice on with no speech server, and 300/60s burst 60", async () => {
    const settings = await loadSettings(pathsAt("voice-defaults"));
    assert.equal(settings.voice.readAloud, true);
    assert.equal(settings.voice.dictation, true);
    assert.equal(settings.voice.ttsBaseUrl, "");
    assert.deepEqual(settings.toolRateLimit, { limit: 300, windowSeconds: 60, burst: 60 });
  });

  it("round-trip through saveSettings and survive an unrelated patch", async () => {
    const paths = pathsAt("voice-roundtrip");
    await saveSettings(paths, {
      voice: {
        readAloud: false,
        dictation: true,
        ttsBaseUrl: "http://127.0.0.1:8080/v1",
        ttsModel: "kokoro",
        ttsVoice: "af_heart",
        ttsApiKey: "tts-key",
        sttBaseUrl: "",
        sttModel: "",
        sttApiKey: "",
      },
      toolRateLimit: { limit: 10, windowSeconds: 30, burst: 3 },
    });
    const after = await saveSettings(paths, { model: "another-model" });
    assert.equal(after.voice.readAloud, false);
    assert.equal(after.voice.ttsModel, "kokoro");
    assert.deepEqual(after.toolRateLimit, { limit: 10, windowSeconds: 30, burst: 3 });
    const reloaded = await loadSettings(paths);
    assert.equal(reloaded.voice.ttsApiKey, "tts-key");
    assert.deepEqual(reloaded.toolRateLimit, { limit: 10, windowSeconds: 30, burst: 3 });
  });

  it("nonsense in the file falls back instead of breaking the daemon", async () => {
    const paths = pathsAt("voice-nonsense");
    writeFileSync(
      paths.configFile,
      JSON.stringify({ voice: "yes", toolRateLimit: { limit: "many" } }),
    );
    const settings = await loadSettings(paths);
    assert.equal(settings.voice.readAloud, true);
    assert.deepEqual(settings.toolRateLimit, { limit: 300, windowSeconds: 60, burst: 60 });
  });
});

describe("first-run setup state", () => {
  it("the untouched default is not a chosen model; a picked one is", async () => {
    const fresh = await loadSettings(pathsAt("setup-fresh"));
    assert.equal(modelConfigured(fresh), false);
    assert.equal(fresh.setupGuideDismissed, false);
    // A local server the owner really picked has a real model name.
    assert.equal(modelConfigured({ ...fresh, model: "qwen3-8b" }), true);
    assert.equal(
      modelConfigured({ provider: "openai", model: "gpt-x", apiKey: "k", baseUrl: "https://api.example/v1" }),
      true,
    );
    assert.equal(modelConfigured({ ...fresh, model: "  " }), false);
    assert.equal(modelConfigured({ ...fresh, model: "qwen3-8b", baseUrl: "" }), false);
  });

  it("the guide dismissal round-trips and only a literal true dismisses", async () => {
    const paths = pathsAt("setup-dismissed");
    await saveSettings(paths, { setupGuideDismissed: true });
    assert.equal((await loadSettings(paths)).setupGuideDismissed, true);
    const after = await saveSettings(paths, { model: "another-model" });
    assert.equal(after.setupGuideDismissed, true);
    const stringly = pathsAt("setup-stringly");
    writeFileSync(stringly.configFile, JSON.stringify({ setupGuideDismissed: "true" }));
    assert.equal((await loadSettings(stringly)).setupGuideDismissed, false);
    await assert.rejects(saveSettings(paths, { setupGuideDismissed: "yes" }), /must be a boolean/);
  });
});
