import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import { withTempDir } from "../testing/temp-dir.js";
import {
  generateStatus,
  removeGenerateKey,
  saveGenerateConfig,
  saveGenerateKey,
} from "./generate-config-store.js";

describe("generate config store", () => {
  it("status defaults are empty and key/workflow are boolean-only", async () => {
    await withTempDir(async (home) => {
      const empty = await generateStatus(home);
      assert.equal(empty.backend, "");
      assert.equal(empty.timeoutMs, null);
      assert.equal(empty.workflowSet, false);
      assert.equal(empty.apiKeySet, false);
      assert.equal(empty.problem, null);

      await saveGenerateConfig(home, {
        backend: "comfyui",
        baseUrl: "http://127.0.0.1:8188",
        model: " m ",
        timeoutMs: 5000,
        workflow: { nodes: [] },
      });
      await saveGenerateKey(home, "  key-1  ");
      const status = await generateStatus(home);
      assert.equal(status.backend, "comfyui");
      assert.equal(status.model, "m");
      assert.equal(status.timeoutMs, 5000);
      assert.equal(status.workflowSet, true);
      assert.equal(status.apiKeySet, true);
      assert.ok(!JSON.stringify(status).includes("key-1"));
    });
  });

  it("empty strings and null clear fields; untouched fields survive", async () => {
    await withTempDir(async (home) => {
      await saveGenerateConfig(home, { backend: "comfyui", model: "m", timeoutMs: 10 });
      await saveGenerateConfig(home, { backend: "", timeoutMs: null, workflow: null });
      const status = await generateStatus(home);
      assert.equal(status.backend, "");
      assert.equal(status.model, "m");
      assert.equal(status.timeoutMs, null);
    });
  });

  it("bad backend names, urls and numbers are refused without writing", async () => {
    await withTempDir(async (home) => {
      await saveGenerateConfig(home, { backend: "comfyui" });
      await assert.rejects(
        saveGenerateConfig(home, { backend: "Not A Name!" }),
        /backend must be a provider name/,
      );
      await assert.rejects(
        saveGenerateConfig(home, { baseUrl: "ftp://x.example" }),
        /must start with http/,
      );
      await assert.rejects(
        saveGenerateConfig(home, { baseUrl: "https://u:p@x.example" }),
        /must not contain a user name or password/,
      );
      await assert.rejects(
        saveGenerateConfig(home, { timeoutMs: -1 }),
        /timeoutMs must be a positive number/,
      );
      await assert.rejects(
        saveGenerateConfig(home, { maxBytes: Number.NaN }),
        /maxBytes must be a positive number/,
      );
      assert.equal((await generateStatus(home)).backend, "comfyui");
      assert.equal((await generateStatus(home)).timeoutMs, null);
    });
  });

  it("non-positive numbers already in the file read as unset", async () => {
    await withTempDir(async (home) => {
      await writeFile(
        join(home, "generate.json"),
        JSON.stringify({ timeoutMs: 0, pollIntervalMs: "fast", workflow: [1] }),
        "utf8",
      );
      const status = await generateStatus(home);
      assert.equal(status.timeoutMs, null);
      assert.equal(status.pollIntervalMs, null);
      assert.equal(status.workflowSet, false);
    });
  });

  it("an empty key is refused; removing the key keeps the rest", async () => {
    await withTempDir(async (home) => {
      await assert.rejects(saveGenerateKey(home, " "), /the key is empty/);
      await saveGenerateConfig(home, { backend: "comfyui" });
      await saveGenerateKey(home, "key-1");
      await removeGenerateKey(home);
      assert.equal((await generateStatus(home)).apiKeySet, false);
      assert.equal((await generateStatus(home)).backend, "comfyui");
    });
  });

  it("a malformed file is a problem; saves refuse, remove is the way out", async () => {
    await withTempDir(async (home) => {
      const raw = "{broken";
      await writeFile(join(home, "generate.json"), raw, "utf8");
      assert.equal((await generateStatus(home)).problem, "generate.json is not valid JSON");
      await assert.rejects(saveGenerateConfig(home, { backend: "comfyui" }), /not valid JSON/);
      await assert.rejects(saveGenerateKey(home, "key-1"), /not valid JSON/);
      assert.equal(await readFile(join(home, "generate.json"), "utf8"), raw);
      await removeGenerateKey(home);
      assert.deepEqual(JSON.parse(await readFile(join(home, "generate.json"), "utf8")), {
        apiKey: null,
      });
    });
  });
});
