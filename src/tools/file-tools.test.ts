import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve as resolvePath } from "node:path";
import test from "node:test";

import { createFileTools, type ResolvePath } from "./file-tools.js";

/**
 * The file tools behind `createFileTools`: edit, glob, grep, read_many,
 * outline, tree, stat, hash, move, mkdir, delete. Each is exercised against a
 * real temporary folder through the same interface the model sees.
 */

/** The workspace policy, reduced to the boundary the tools under test need. */
const resolve: ResolvePath = (cwd, target, write = false) => {
  void write;
  const value = typeof target === "string" && target.length > 0 ? target : ".";
  const full = resolvePath(cwd, value);
  const rel = relative(cwd, full);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`path falls outside the working directory: ${String(target)}`);
  }
  return full;
};

function tools(): Map<string, ReturnType<typeof createFileTools>[number]> {
  return new Map(createFileTools(resolve).map((tool) => [tool.name, tool]));
}

async function workspace(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "roan-file-tools-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("edit_file replaces one unique piece of text and returns a diff", async (t) => {
  const cwd = await workspace(t);
  await writeFile(join(cwd, "a.ts"), "const x = 1;\nconst y = 2;\n", "utf8");
  const tool = tools().get("edit_file");
  assert.ok(tool);

  const diff = await tool.run(
    { path: "a.ts", old_text: "const y = 2;", new_text: "const y = 3;" },
    { cwd },
  );
  assert.match(diff, /\+const y = 3;/);
  assert.match(diff, /-const y = 2;/);
  assert.equal(await readFile(join(cwd, "a.ts"), "utf8"), "const x = 1;\nconst y = 3;\n");

  // Ambiguous text is refused instead of editing the wrong occurrence.
  await assert.rejects(() => tool.run({ path: "a.ts", old_text: "const", new_text: "let" }, { cwd }), /occurs 2 times/);
});

test("glob finds files by pattern inside the folder", async (t) => {
  const cwd = await workspace(t);
  await mkdir(join(cwd, "src", "deep"), { recursive: true });
  await writeFile(join(cwd, "src", "a.ts"), "", "utf8");
  await writeFile(join(cwd, "src", "deep", "b.ts"), "", "utf8");
  await writeFile(join(cwd, "src", "c.md"), "", "utf8");

  const out = await tools().get("glob")!.run({ pattern: "**/*.ts" }, { cwd });
  assert.match(out, /src\/a\.ts/);
  assert.match(out, /src\/deep\/b\.ts/);
  assert.doesNotMatch(out, /c\.md/);
});

test("grep returns path:line matches and honours include", async (t) => {
  const cwd = await workspace(t);
  await writeFile(join(cwd, "a.ts"), "one\nNEEDLE here\n", "utf8");
  await writeFile(join(cwd, "b.md"), "NEEDLE in markdown\n", "utf8");

  const onlyTs = await tools().get("grep")!.run({ pattern: "NEEDLE", include: "*.ts" }, { cwd });
  assert.match(onlyTs, /a\.ts:2: NEEDLE here/);
  assert.doesNotMatch(onlyTs, /b\.md/);

  const literal = await tools().get("grep")!.run({ pattern: "NEEDLE in", literal: true }, { cwd });
  assert.match(literal, /b\.md:1:/);
});

test("read_many, outline, tree, stat and hash read what they say", async (t) => {
  const cwd = await workspace(t);
  await mkdir(join(cwd, "src"), { recursive: true });
  await writeFile(join(cwd, "src", "lib.ts"), "export function hello(): string {\n  return 'hi';\n}\n", "utf8");
  await writeFile(join(cwd, "notes.md"), "notes\n", "utf8");
  const map = tools();

  const many = await map.get("read_many")!.run({ paths: ["notes.md", "src/lib.ts"] }, { cwd });
  assert.match(many, /notes\.md/);
  assert.match(many, /export function hello/);

  const decls = await map.get("outline")!.run({ path: "src/lib.ts" }, { cwd });
  assert.match(decls, /function hello/);

  const tree = await map.get("tree")!.run({ path: "." }, { cwd });
  assert.match(tree, /src\//);
  assert.match(tree, /notes\.md/);

  const stat = await map.get("stat")!.run({ paths: ["notes.md"] }, { cwd });
  assert.match(stat, /notes\.md: file, \d+ bytes/);

  const hash = await map.get("hash")!.run({ path: "notes.md" }, { cwd });
  assert.match(hash, /[0-9a-f]{64}/);
});

test("move_path, mkdir and delete_path change the tree, and refuse the unsafe cases", async (t) => {
  const cwd = await workspace(t);
  await mkdir(join(cwd, "src"), { recursive: true });
  await writeFile(join(cwd, "src", "old.ts"), "x", "utf8");
  const map = tools();

  assert.match(await map.get("mkdir")!.run({ path: "dest" }, { cwd }), /created dest/);
  assert.match(
    await map.get("move_path")!.run({ from: "src/old.ts", to: "dest/new.ts" }, { cwd }),
    /moved file: src\/old\.ts -> dest\/new\.ts/,
  );
  assert.equal(await readFile(join(cwd, "dest", "new.ts"), "utf8"), "x");
  // Never overwrites.
  await writeFile(join(cwd, "src", "again.ts"), "x", "utf8");
  await assert.rejects(
    () => map.get("move_path")!.run({ from: "src/again.ts", to: "dest/new.ts" }, { cwd }),
    /overwrite|exists/i,
  );
  // A delete without confirm is refused before touching the disk.
  await assert.rejects(() => map.get("delete_path")!.run({ path: "dest/new.ts", confirm: false }, { cwd }), /confirm/);
  assert.match(await map.get("delete_path")!.run({ path: "dest/new.ts", confirm: true }, { cwd }), /deleted file/);
});

test("a path outside the working directory is refused", async (t) => {
  const cwd = await workspace(t);
  await assert.rejects(
    () => tools().get("edit_file")!.run({ path: "../escape.ts", old_text: "a", new_text: "b" }, { cwd }),
    /outside the working directory/,
  );
});
