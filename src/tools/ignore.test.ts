import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadGitignore } from "./ignore.js";
import { glob } from "./glob.js";
import { grep } from "./search.js";
import { listTree } from "./tree.js";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "roan-ignore-"));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function write(dir: string, rel: string, content = "needle\n"): Promise<void> {
  const target = path.join(dir, rel);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, "utf8");
}

describe(".gitignore rules", () => {
  it("matches basenames at any depth, anchored paths only at the root, and directories with their contents", async () => {
    await withTempDir(async (dir) => {
      await write(dir, ".gitignore", "*.log\n/build\ncache/\n# a comment\n\n");
      const ignore = await loadGitignore(dir);
      assert.equal(ignore.isIgnored("a.log", false), true);
      assert.equal(ignore.isIgnored("src/deep/a.log", false), true);
      assert.equal(ignore.isIgnored("src/a.ts", false), false);
      assert.equal(ignore.isIgnored("build", true), true);
      assert.equal(ignore.isIgnored("build/out.js", false), true);
      assert.equal(ignore.isIgnored("src/build", true), false);
      assert.equal(ignore.isIgnored("src/cache", true), true);
      assert.equal(ignore.isIgnored("src/cache/x.bin", false), true);
      // A directory-only rule does not hide a file of the same name.
      assert.equal(ignore.isIgnored("cache", false), false);
    });
  });

  it("lets a negation and a deeper .gitignore overrule a shallower rule", async () => {
    await withTempDir(async (dir) => {
      await write(dir, ".gitignore", "*.log\n!important.log\n");
      await write(dir, "src/.gitignore", "generated.ts\n");
      await write(dir, "src/generated.ts");
      await write(dir, "generated.ts");
      const ignore = await loadGitignore(dir);
      assert.equal(ignore.isIgnored("important.log", false), false);
      assert.equal(ignore.isIgnored("src/important.log", false), false);
      assert.equal(ignore.isIgnored("other.log", false), true);
      assert.equal(ignore.isIgnored("src/generated.ts", false), true);
      assert.equal(ignore.isIgnored("generated.ts", false), false);
    });
  });

  it("supports ** in the middle of a pattern", async () => {
    await withTempDir(async (dir) => {
      await write(dir, ".gitignore", "docs/**/draft.md\n");
      const ignore = await loadGitignore(dir);
      assert.equal(ignore.isIgnored("docs/draft.md", false), true);
      assert.equal(ignore.isIgnored("docs/a/b/draft.md", false), true);
      assert.equal(ignore.isIgnored("docs/a/final.md", false), false);
      assert.equal(ignore.isIgnored("other/draft.md", false), false);
    });
  });

  it("no .gitignore means no rules", async () => {
    await withTempDir(async (dir) => {
      const ignore = await loadGitignore(dir);
      assert.equal(ignore.ruleCount, 0);
      assert.equal(ignore.isIgnored("anything.log", false), false);
    });
  });
});

describe(".gitignore in the discovery tools", () => {
  async function seed(dir: string): Promise<void> {
    await write(dir, ".gitignore", "*.log\nbuild/\n");
    await write(dir, "src/a.ts");
    await write(dir, "src/debug.log");
    await write(dir, "build/out.ts");
    await write(dir, "notes.md");
  }

  it("glob hides ignored files and directories", async () => {
    await withTempDir(async (dir) => {
      await seed(dir);
      assert.deepEqual(await glob("**/*.ts", dir), ["src/a.ts"]);
      assert.deepEqual(await glob("**/*.log", dir), []);
      assert.deepEqual(await glob("src/*", dir), ["src/a.ts"]);
    });
  });

  it("grep skips ignored files but still searches a named file", async () => {
    await withTempDir(async (dir) => {
      await seed(dir);
      const all = await grep("needle", dir);
      assert.deepEqual(
        all.matches.map((match) => match.file).sort(),
        ["notes.md", "src/a.ts"],
      );
      const named = await grep("needle", path.join(dir, "src/debug.log"));
      assert.equal(named.matches.length, 1);
    });
  });

  it("tree hides ignored entries", async () => {
    await withTempDir(async (dir) => {
      await seed(dir);
      const tree = await listTree(dir);
      assert.match(tree.text, /a\.ts/);
      assert.match(tree.text, /notes\.md/);
      assert.doesNotMatch(tree.text, /debug\.log|build/);
    });
  });
});
