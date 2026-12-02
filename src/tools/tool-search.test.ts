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
