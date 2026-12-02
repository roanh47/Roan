import assert from "node:assert/strict";
import test from "node:test";

import { allTools } from "../tools.js";

/**
 * The toolset a real turn is offered. This is the contract the model works
 * with: the four core file tools, the file tools that edit and search, the
 * shell, the browser, the web plugin and the context tools. A name missing
 * here is a capability the model does not have, whatever exists in `src/`.
 */
test("the model is offered the file tools, the shell and the browser", () => {
  const names = new Set(allTools().map((tool) => tool.name));
  for (const name of [
    "read_file",
    "write_file",
    "list_dir",
    "run_shell",
    "edit_file",
    "glob",
    "grep",
    "read_many",
    "outline",
    "tree",
    "stat",
    "hash",
    "move_path",
    "mkdir",
    "delete_path",
    "browser",
    "git_status",
    "git_diff",
    "git_log",
  ]) {
    assert.ok(names.has(name), `the model is not offered ${name}`);
  }
});
