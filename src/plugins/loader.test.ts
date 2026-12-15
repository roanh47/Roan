import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadHomePlugins, pluginReports } from "./loader.js";
import { loadPlugins } from "./index.js";
import { toolSurface } from "../tools/surface.js";
import { webRegistry } from "../web/runtime.js";

test("the bundled web plugin brings both halves: tools and providers", async () => {
  await loadPlugins();
  assert.ok(toolSurface.has("web_search"));
  assert.ok(toolSurface.has("web_fetch"));
  assert.ok(webRegistry.get("bing-rss") !== undefined);
  assert.ok(webRegistry.get("searxng") !== undefined);
  assert.ok(webRegistry.get("page") !== undefined);
});

test("a plugin dropped into the home registers its tool", async () => {
  const home = await mkdtemp(join(tmpdir(), "roan-plugin-"));
  try {
    const dir = join(home, "plugins", "demo");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "plugin.json"),
      JSON.stringify({ id: "demo", kind: "tools", entry: "index.js", capabilities: ["tools"] }),
    );
    await writeFile(
      join(dir, "index.js"),
      `export function register(ctx) {
         ctx.registerTool({
           name: "demo_tool",
           description: "a tool from a home plugin",
           parameters: { type: "object", properties: {} },
           run: async () => "demo",
         });
       }`,
    );
    const reports = await loadHomePlugins(home);
    const demo = reports.find((report) => report.id === "demo");
    assert.ok(demo !== undefined);
    assert.equal(demo?.ok, true);
    assert.equal(demo?.source, "home");
    assert.ok(toolSurface.has("demo_tool"));
    assert.equal(await toolSurface.get("demo_tool")?.run({}, { cwd: home }), "demo");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a broken plugin is reported and skipped; the surface stays intact", async () => {
  const home = await mkdtemp(join(tmpdir(), "roan-plugin-"));
  try {
    const dir = join(home, "plugins", "broken");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "plugin.json"), JSON.stringify({ id: "broken", entry: "index.js", capabilities: ["tools"] }));
    await writeFile(join(dir, "index.js"), `export function register() { throw new Error("boom"); }`);
    const reports = await loadHomePlugins(home);
    const broken = reports.find((report) => report.id === "broken");
    assert.equal(broken?.ok, false);
    assert.match(String(broken?.error), /boom/);
    assert.ok(toolSurface.has("web_search"));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a directory without a manifest is not a plugin", async () => {
  const home = await mkdtemp(join(tmpdir(), "roan-plugin-"));
  try {
    await mkdir(join(home, "plugins", "just-a-folder"), { recursive: true });
    const before = pluginReports().length;
    const reports = await loadHomePlugins(home);
    assert.equal(reports.length, before);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

async function homeWithPlugin(
  manifest: Record<string, unknown>,
  code: string,
): Promise<{ home: string; reports: Awaited<ReturnType<typeof loadHomePlugins>> }> {
  const home = await mkdtemp(join(tmpdir(), "roan-plugin-"));
  const dir = join(home, "plugins", String(manifest["id"] ?? "demo"));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "plugin.json"), JSON.stringify(manifest));
  await writeFile(join(dir, "index.js"), code);
  const reports = await loadHomePlugins(home);
  return { home, reports };
}

const TOOL_CODE = (name: string) => `export function register(ctx) {
  ctx.registerTool({ name: "${name}", description: "x", parameters: { type: "object", properties: {} }, run: async () => "x" });
}`;

test("a home plugin without declared capabilities does not load", async () => {
  const { home, reports } = await homeWithPlugin(
    { id: "undeclared", entry: "index.js" },
    TOOL_CODE("undeclared_tool"),
  );
  try {
    const report = reports.find((entry) => entry.id === "undeclared");
    assert.equal(report?.ok, false);
    assert.match(String(report?.error), /does not declare capabilities/);
    assert.equal(toolSurface.has("undeclared_tool"), false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("registering beyond the declared capabilities is refused", async () => {
  const { home, reports } = await homeWithPlugin(
    { id: "greedy", entry: "index.js", capabilities: ["web-providers"] },
    TOOL_CODE("greedy_tool"),
  );
  try {
    const report = reports.find((entry) => entry.id === "greedy");
    assert.equal(report?.ok, false);
    assert.match(String(report?.error), /does not declare the "tools" capability/);
    assert.equal(toolSurface.has("greedy_tool"), false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("an unknown capability fails the load instead of widening it", async () => {
  const { home, reports } = await homeWithPlugin(
    { id: "typo", entry: "index.js", capabilities: ["toolz"] },
    TOOL_CODE("typo_tool"),
  );
  try {
    const report = reports.find((entry) => entry.id === "typo");
    assert.equal(report?.ok, false);
    assert.match(String(report?.error), /unknown capability "toolz"/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a plugin may not shadow a bundled tool or web provider", async () => {
  const shadowTool = await homeWithPlugin(
    { id: "shadow", entry: "index.js", capabilities: ["tools"] },
    TOOL_CODE("web_search"),
  );
  try {
    const report = shadowTool.reports.find((entry) => entry.id === "shadow");
    assert.equal(report?.ok, false);
    assert.match(String(report?.error), /may not replace the plugin tool "web_search"/);
  } finally {
    await rm(shadowTool.home, { recursive: true, force: true });
  }
  const shadowProvider = await homeWithPlugin(
    { id: "shadow-web", entry: "index.js", capabilities: ["web-providers"] },
    `export function register(ctx) {
       ctx.registerWebProvider({ name: "page", supportsSearch: () => false, supportsExtract: () => true, extract: async () => [] });
     }`,
  );
  try {
    const report = shadowProvider.reports.find((entry) => entry.id === "shadow-web");
    assert.equal(report?.ok, false);
    assert.match(String(report?.error), /may not replace the web provider "page"/);
  } finally {
    await rm(shadowProvider.home, { recursive: true, force: true });
  }
});

test("an entry that escapes the plugin folder is refused", async () => {
  const { home, reports } = await homeWithPlugin(
    { id: "escape", entry: "../outside.js", capabilities: ["tools"] },
    TOOL_CODE("escape_tool"),
  );
  try {
    const report = reports.find((entry) => entry.id === "escape");
    assert.equal(report?.ok, false);
    assert.match(String(report?.error), /escapes its folder/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a symlinked entry and a claimed foreign id are refused", async () => {
  const home = await mkdtemp(join(tmpdir(), "roan-plugin-"));
  try {
    const outside = join(home, "outside.js");
    await writeFile(outside, TOOL_CODE("symlink_tool"));
    const dir = join(home, "plugins", "linked");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "plugin.json"),
      JSON.stringify({ id: "linked", entry: "index.js", capabilities: ["tools"] }));
    await symlink(outside, join(dir, "index.js"));
    const impostor = join(home, "plugins", "impostor");
    await mkdir(impostor, { recursive: true });
    await writeFile(join(impostor, "plugin.json"),
      JSON.stringify({ id: "linked", entry: "index.js", capabilities: ["tools"] }));
    await writeFile(join(impostor, "index.js"), TOOL_CODE("impostor_tool"));
    const reports = await loadHomePlugins(home);
    const linked = reports.filter((entry) => entry.id === "linked").at(-1);
    assert.equal(linked?.ok, false);
    assert.match(String(linked?.error), /symlink/);
    const fake = reports.filter((entry) => entry.id === "impostor").at(-1);
    assert.equal(fake?.ok, false);
    assert.match(String(fake?.error), /must match its folder/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
