import assert from "node:assert/strict";
import test from "node:test";

import { createToolSearchTool } from "./tool-search.js";
import type { Tool } from "../types.js";

function tool(name: string, description: string): Tool {
  return { name, description, parameters: {}, run: async () => "" };
}

test("tool_search finds tools by name or purpose and never lists itself", async () => {
  const tools = [
    tool("edit_file", "Replace one piece of text in a file"),
    tool("github_issues", "List issues of a GitHub repository"),
    tool("tool_search", "Find a tool"),
  ];
  const search = createToolSearchTool(() => tools);
  const byName = await search.run({ query: "edit" }, { cwd: "/tmp" });
  assert.match(byName, /edit_file/);
  assert.doesNotMatch(byName, /github_issues/);

  const byPurpose = await search.run({ query: "github" }, { cwd: "/tmp" });
  assert.match(byPurpose, /github_issues — List issues/);

  const all = await search.run({}, { cwd: "/tmp" });
  assert.match(all, /edit_file/);
  assert.doesNotMatch(all, /tool_search/);
  assert.match(await search.run({ query: "nothing-matches" }, { cwd: "/tmp" }), /no tool matches/);
});

import { createDeferredSurface, DEFER_THRESHOLD } from "./tool-search.js";

function manyTools(count: number): Tool[] {
  return Array.from({ length: count }, (_, index) => ({
    name: index === 0 ? "read_file" : `mcp_tool_${String(index)}`,
    description: `Does job ${String(index)}. With a long tail the summary must not carry.`,
    parameters: {
      type: "object",
      properties: { [`secret_arg_${String(index)}`]: { type: "string" } },
      required: [`secret_arg_${String(index)}`],
    },
    run: async () => `ran ${String(index)}`,
  }));
}

test("few tools: nothing is deferred and every spec is full", () => {
  const surface = createDeferredSurface(manyTools(DEFER_THRESHOLD));
  assert.equal(surface.active, false);
  assert.deepEqual(surface.deferredNames, []);
  assert.equal(surface.gate("mcp_tool_1"), null);
});

test("many tools: non-core tools travel as name + summary, core stays full", () => {
  const surface = createDeferredSurface(manyTools(DEFER_THRESHOLD + 5));
  assert.equal(surface.active, true);
  assert.ok(surface.deferredNames.includes("mcp_tool_3"));
  assert.ok(!surface.deferredNames.includes("read_file"));
  const specs = JSON.stringify(surface.specs());
  assert.match(specs, /read_file/);
  assert.match(specs, /secret_arg_0/);
  assert.doesNotMatch(specs, /secret_arg_3/);
  assert.match(specs, /Deferred: load the full schema with tool_search/);
  assert.match(surface.gate("mcp_tool_3") ?? "", /tool_search/);
});

test("tool_search loads a deferred schema, then the gate opens and specs carry it", async () => {
  const surface = createDeferredSurface(manyTools(DEFER_THRESHOLD + 5));
  const found = await surface.tool.run({ query: "job 3" }, { cwd: "/tmp" });
  assert.match(found, /mcp_tool_3/);
  assert.match(found, /deferred/);
  const loaded = await surface.tool.run({ load: ["mcp_tool_3"] }, { cwd: "/tmp" });
  assert.match(loaded, /secret_arg_3/);
  assert.equal(surface.gate("mcp_tool_3"), null);
  assert.deepEqual(surface.loadedNames(), ["mcp_tool_3"]);
  assert.match(JSON.stringify(surface.specs()), /secret_arg_3/);
  const unknown = await surface.tool.run({ load: ["nope"] }, { cwd: "/tmp" });
  assert.match(unknown, /unknown tool: "nope"/);
});

test("an exact-name query loads, and setOffered hides unoffered tools", async () => {
  const surface = createDeferredSurface(manyTools(DEFER_THRESHOLD + 5));
  surface.setOffered(new Set(["read_file", "mcp_tool_4", "tool_search"]));
  assert.doesNotMatch(JSON.stringify(surface.specs()), /mcp_tool_3/);
  const hidden = await surface.tool.run({ load: ["mcp_tool_3"] }, { cwd: "/tmp" });
  assert.match(hidden, /unknown tool/);
  const loaded = await surface.tool.run({ query: "mcp_tool_4" }, { cwd: "/tmp" });
  assert.match(loaded, /secret_arg_4/);
});
