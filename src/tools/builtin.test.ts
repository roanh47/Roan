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

test("read_file extracts PDF text and renders notebooks instead of binary/JSON", async () => {
  const { mkdtemp, writeFile: write } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { readFile } = await import("../tools.js");
  const dir = await mkdtemp(path.join(tmpdir(), "roan-read-"));
  const content = "BT (from the pdf) Tj ET";
  await write(
    path.join(dir, "doc.pdf"),
    `%PDF-1.7\n1 0 obj\n<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream\nendobj\n%%EOF`,
  );
  await write(
    path.join(dir, "lab.ipynb"),
    JSON.stringify({ cells: [{ cell_type: "markdown", source: "# Notes" }], metadata: {}, nbformat: 4 }),
  );
  const ctx = { cwd: dir };
  assert.equal(await readFile.run({ path: "doc.pdf" }, ctx), "from the pdf");
  assert.equal(await readFile.run({ path: "lab.ipynb" }, ctx), "# Notes");
  // Oversized PDFs/notebooks are refused by size before being read whole.
  const { truncate } = await import("node:fs/promises");
  await write(path.join(dir, "huge.pdf"), "%PDF-1.7");
  await truncate(path.join(dir, "huge.pdf"), 33 * 1024 * 1024);
  await assert.rejects(readFile.run({ path: "huge.pdf" }, ctx), /too large to read/);
  await write(path.join(dir, "huge.ipynb"), "{}");
  await truncate(path.join(dir, "huge.ipynb"), 17 * 1024 * 1024);
  await assert.rejects(readFile.run({ path: "huge.ipynb" }, ctx), /too large to read/);
});
