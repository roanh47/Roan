import assert from "node:assert/strict";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, it } from "node:test";

import { withTempDir } from "../testing/temp-dir.js";
import { tempPathFor, writeFileAtomic, writeFileAtomicSync } from "./atomic-file.js";

describe("atomic file writes", () => {
  it("temp names sit beside the target, are hidden, and never repeat", () => {
    const target = join("some", "dir", "config.json");
    const a = tempPathFor(target);
    const b = tempPathFor(target);
    assert.equal(dirname(a), dirname(target));
    assert.match(basename(a), /^\.config\.json\.\d+\.[0-9a-f]{12}\.tmp$/);
    assert.notEqual(a, b);
  });

  it("sync write creates parent dirs, replaces content, leaves no temp behind", async () => {
    await withTempDir(async (dir) => {
      const target = join(dir, "deep", "nested", "a.txt");
      writeFileAtomicSync(target, "first");
      assert.equal(await readFile(target, "utf8"), "first");
      writeFileAtomicSync(target, Buffer.from([0, 1, 2, 255]));
      assert.deepEqual([...(await readFile(target))], [0, 1, 2, 255]);
      assert.deepEqual(await readdir(dirname(target)), ["a.txt"]);
    });
  });

  it("async write has the same contract", async () => {
    await withTempDir(async (dir) => {
      const target = join(dir, "a.txt");
      await writeFile(target, "old and longer content", "utf8");
      await writeFileAtomic(target, "new");
      assert.equal(await readFile(target, "utf8"), "new");
      assert.deepEqual(await readdir(dir), ["a.txt"]);
    });
  });

  it("the requested mode lands on the target, defaulting to owner-only", async () => {
    await withTempDir(async (dir) => {
      const secret = join(dir, "secret.txt");
      writeFileAtomicSync(secret, "x");
      assert.equal((await stat(secret)).mode & 0o777, 0o600);
      const shared = join(dir, "shared.txt");
      await writeFileAtomic(shared, "x", 0o644);
      assert.equal((await stat(shared)).mode & 0o777, 0o644);
      // Overwriting a loose file tightens it back to the requested mode.
      writeFileAtomicSync(shared, "y");
      assert.equal((await stat(shared)).mode & 0o777, 0o600);
    });
  });

  it("a failed rename cleans up its temp file and keeps the old target", async () => {
    await withTempDir(async (dir) => {
      // Renaming a file over a non-empty directory fails on every platform.
      const target = join(dir, "blocked");
      await mkdir(join(target, "child"), { recursive: true });
      assert.throws(() => writeFileAtomicSync(target, "x"));
      await assert.rejects(writeFileAtomic(target, "x"));
      assert.deepEqual((await readdir(dir)).sort(), ["blocked"]);
      assert.deepEqual(await readdir(target), ["child"]);
    });
  });

  it("concurrent async writes to one target leave one whole version, no temps", async () => {
    await withTempDir(async (dir) => {
      const target = join(dir, "a.txt");
      const versions = Array.from({ length: 8 }, (_, i) => `version-${String(i)}`.repeat(50));
      await Promise.all(versions.map((version) => writeFileAtomic(target, version)));
      const final = await readFile(target, "utf8");
      assert.ok(versions.includes(final), "final content is one complete version");
      assert.deepEqual(await readdir(dir), ["a.txt"]);
    });
  });
});
