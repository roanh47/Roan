import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createChartTool, createGenerationTool, createResearchTool, createWebhookTool, GENERATED_DIR } from "./integration-tools.js";
import { generationRegistry } from "../generate/runtime.js";

/** A provider that answers with three bytes and a mime type, no network. */
test("generate_image saves the bytes into the working directory", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "roan-generate-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const bytes = Uint8Array.from([137, 80, 78, 71]);
  generationRegistry.register({
    name: "fake-images",
    kind: "image",
    isAvailable: () => true,
    generate: async () => ({ bytes, mime: "image/png" }),
  });

  const tool = createGenerationTool("image", async () => ({ imageBackend: "fake-images" }));
  const output = await tool.run({ prompt: "a cat" }, { cwd: dir });
  assert.match(output, /saved image to generated\/\d+\.png/);

  const files = await readdir(join(dir, GENERATED_DIR));
  assert.equal(files.length, 1);
  const written = await readFile(join(dir, GENERATED_DIR, files[0] ?? ""));
  assert.deepEqual([...written], [...bytes]);
});

/** Without a provider the tool fails honestly instead of pretending. */
test("generate_image names the missing provider", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "roan-generate-none-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const tool = createGenerationTool("image", async () => ({ imageBackend: "not-installed" }));
  await assert.rejects(() => tool.run({ prompt: "a cat" }, { cwd: dir }), /not-installed/);
});

/** Research still produces a report when the web lanes are down. */
test("research reports what it could not find instead of throwing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "roan-research-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const tool = createResearchTool(async () => "[]");
  const report = await tool.run({ question: "What is Roan?" }, { cwd: dir });
  assert.match(report, /What is Roan\?/);
  assert.match(report, /stopped: no-sources/);
});

test("chart validates a spec and returns a readable table", async () => {
  const tool = createChartTool();
  const out = await tool.run(
    { type: "bar", title: "Tests", labels: ["mon", "tue"], values: [3, 5] },
    { cwd: "/tmp" },
  );
  assert.match(out, /Tests/);
  assert.match(out, /mon/);
  assert.match(out, /5/);
  await assert.rejects(
    () => tool.run({ type: "bar", title: "bad", labels: ["a"], values: [1, 2] }, { cwd: "/tmp" }),
    /same length|labels/i,
  );
});

test("send_webhook explains what is missing instead of pretending", async () => {
  const tool = createWebhookTool(async () => null);
  await assert.rejects(() => tool.run({ event: "ping" }, { cwd: "/tmp" }), /no webhook configured/);
  const keyless = createWebhookTool(async () => ({ url: "https://example.com/hook" }));
  await assert.rejects(() => keyless.run({ event: "ping" }, { cwd: "/tmp" }), /secret is missing/);
});
