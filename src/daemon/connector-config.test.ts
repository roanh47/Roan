import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { loadGenerateConfig } from "../generate/config.js";
import {
  generateStatus,
  githubTokenStatus,
  loadGithubToken,
  loadWebhookSettings,
  removeGenerateKey,
  removeGithubToken,
  removeWebhookSecret,
  saveGenerateConfig,
  saveGenerateKey,
  saveGithubToken,
  saveWebhookSecret,
  saveWebhookUrl,
  webhookStatus,
} from "./connector-config.js";
import { handleConnectorFrame } from "./connector-frames.js";

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "roan-connector-config-"));
  try {
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function readJson(home: string, file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(home, file), "utf8")) as Record<string, unknown>;
}

describe("the GitHub tools token", () => {
  it("is set, reported as a boolean only, and removed as a tombstone", async () => {
    await withHome(async (home) => {
      assert.deepEqual(await githubTokenStatus(home), { signedIn: false, problem: null });
      await saveGithubToken(home, "  ghp-secret-token  ");
      assert.equal(await loadGithubToken(home), "ghp-secret-token");
      const status = await githubTokenStatus(home);
      assert.equal(status.signedIn, true);
      assert.ok(!JSON.stringify(status).includes("ghp-secret-token"), "status never carries the token");
      if (process.platform !== "win32") {
        assert.equal((await stat(join(home, "github.json"))).mode & 0o777, 0o600);
        await chmod(join(home, "github.json"), 0o644);
        await saveGithubToken(home, "ghp-other-token");
        assert.equal((await stat(join(home, "github.json"))).mode & 0o777, 0o600, "chmod after write");
      }
      await removeGithubToken(home);
      assert.equal(await loadGithubToken(home), null);
      assert.equal((await readJson(home, "github.json"))["token"], null, "removal is a tombstone");
      await assert.rejects(saveGithubToken(home, "   "), /token is empty/);
    });
  });

  it("keeps other fields and refuses to overwrite a malformed file", async () => {
    await withHome(async (home) => {
      await writeFile(join(home, "github.json"), JSON.stringify({ note: "keep me" }), "utf8");
      await saveGithubToken(home, "ghp-token");
      assert.equal((await readJson(home, "github.json"))["note"], "keep me");
      await writeFile(join(home, "github.json"), "{not json", "utf8");
      assert.equal((await githubTokenStatus(home)).problem, "github.json is not valid JSON");
      await assert.rejects(saveGithubToken(home, "ghp-token"), /not valid JSON/);
      // Removal still works: it is the owner's explicit way out.
      await removeGithubToken(home);
      assert.equal((await readJson(home, "github.json"))["token"], null);
    });
  });
});

describe("the outbound webhook config", () => {
  it("saves url and secret separately and never echoes the secret", async () => {
    await withHome(async (home) => {
      await saveWebhookUrl(home, "https://example.test/hook");
      await saveWebhookSecret(home, "wh-secret");
      const status = await webhookStatus(home);
      assert.deepEqual(status, { url: "https://example.test/hook", secretSet: true, problem: null });
      assert.ok(!JSON.stringify(status).includes("wh-secret"));
      assert.deepEqual(await loadWebhookSettings(home), {
        url: "https://example.test/hook",
        secret: "wh-secret",
      });
      await saveWebhookUrl(home, "https://example.test/other");
      assert.equal((await loadWebhookSettings(home))?.secret, "wh-secret", "url save keeps the secret");
      await removeWebhookSecret(home);
      assert.equal((await webhookStatus(home)).secretSet, false);
      assert.equal((await webhookStatus(home)).url, "https://example.test/other");
      const outbound = (await readJson(home, "webhooks.json"))["outbound"] as Record<string, unknown>;
      assert.equal(outbound["secret"], null, "removal is a tombstone");
    });
  });

  it("refuses a non-https or credentialed url without echoing it", async () => {
    await withHome(async (home) => {
      await assert.rejects(saveWebhookUrl(home, "http://example.test/hook"), /https/);
      await assert.rejects(
        saveWebhookUrl(home, "https://user:wh-password@example.test/hook"),
        (error: unknown) => error instanceof Error && !error.message.includes("wh-password"),
      );
      await assert.rejects(saveWebhookUrl(home, "not a url"), /not a valid URL/);
      assert.equal((await webhookStatus(home)).url, "");
    });
  });
});

describe("the generation config", () => {
  it("saves fields, workflow and key; status hides key and workflow", async () => {
    await withHome(async (home) => {
      await saveGenerateConfig(home, {
        imageBackend: "comfyui",
        baseUrl: "http://127.0.0.1:8188",
        model: "gpt-image-1",
        timeoutMs: 5000,
        workflow: { "1": { class_type: "KSampler" } },
      });
      await saveGenerateKey(home, "gen-secret-key");
      const status = await generateStatus(home);
      assert.equal(status.imageBackend, "comfyui");
      assert.equal(status.workflowSet, true);
      assert.equal(status.apiKeySet, true);
      assert.ok(!JSON.stringify(status).includes("gen-secret-key"));
      assert.ok(!JSON.stringify(status).includes("KSampler"), "workflow is not echoed");
      const loaded = await loadGenerateConfig(home, "model-key");
      assert.equal(loaded.apiKey, "gen-secret-key", "its own key wins over the model key");
      assert.equal(loaded.imageBackend, "comfyui");
      await removeGenerateKey(home);
      assert.equal((await generateStatus(home)).apiKeySet, false);
      assert.equal((await loadGenerateConfig(home, "model-key")).apiKey, "model-key", "falls back");
      await saveGenerateConfig(home, { imageBackend: "", workflow: null, timeoutMs: null });
      const cleared = await generateStatus(home);
      assert.equal(cleared.imageBackend, "");
      assert.equal(cleared.workflowSet, false);
      assert.equal(cleared.timeoutMs, null);
      assert.equal(cleared.baseUrl, "http://127.0.0.1:8188", "untouched fields stay");
    });
  });

  it("validates backend names, addresses and numbers", async () => {
    await withHome(async (home) => {
      await assert.rejects(saveGenerateConfig(home, { imageBackend: "Not A Backend" }), /provider name/);
      await assert.rejects(
        saveGenerateConfig(home, { baseUrl: "https://user:gen-password@example.test" }),
        (error: unknown) => error instanceof Error && !error.message.includes("gen-password"),
      );
      await assert.rejects(saveGenerateConfig(home, { timeoutMs: -1 }), /positive number/);
    });
  });
});

describe("connector frames", () => {
  it("set/status/remove publish immediately and never echo a secret", async () => {
    await withHome(async (home) => {
      let published = 0;
      const deps = {
        home,
        publish: async () => {
          published += 1;
        },
      };
      const set = await handleConnectorFrame("github_token_set", { token: "ghp-frame-secret" }, deps);
      assert.equal(set?.["ok"], true);
      assert.equal(published, 1, "published before the reply");
      assert.ok(!JSON.stringify(set).includes("ghp-frame-secret"));
      const status = await handleConnectorFrame("github_token_status", {}, deps);
      assert.deepEqual(status?.["github"], { signedIn: true, problem: null });
      assert.equal(published, 1, "status does not publish");
      const removed = await handleConnectorFrame("github_token_remove", {}, deps);
      assert.deepEqual(removed?.["github"], { signedIn: false, problem: null });
      assert.equal(published, 2);
      assert.equal(await handleConnectorFrame("not_a_connector_frame", {}, deps), null);
      const bad = await handleConnectorFrame("webhook_config_save", { url: "http://x.test" }, deps);
      assert.equal(bad?.["ok"], false);
      assert.equal(published, 2, "a refused save does not publish");
    });
  });

  it("reports a publish failure instead of claiming it synced", async () => {
    await withHome(async (home) => {
      const reply = await handleConnectorFrame(
        "generate_key_set",
        { apiKey: "gen-frame-secret" },
        {
          home,
          publish: async () => {
            throw new Error("chain store is closed");
          },
        },
      );
      assert.equal(reply?.["ok"], false);
      assert.match(String(reply?.["error"]), /saved on this device, but publishing/);
      assert.ok(!JSON.stringify(reply).includes("gen-frame-secret"));
      assert.equal((await generateStatus(home)).apiKeySet, true, "still saved locally");
    });
  });
});
