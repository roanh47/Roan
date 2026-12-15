import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { gitWorkspaceDiff } from "./git.js";

const run = promisify(execFile);

async function repo(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "roan-git-diff-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  await run("git", ["init", "-q"], { cwd: dir });
  await run("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  await run("git", ["config", "user.name", "Test"], { cwd: dir });
  return dir;
}

test("gitWorkspaceDiff carries staged and unstaged changes, in that order", async (t) => {
  const dir = await repo(t);
  await writeFile(join(dir, "a.txt"), "one\n", "utf8");
  await run("git", ["add", "-A"], { cwd: dir });
  await run("git", ["commit", "-q", "-m", "first"], { cwd: dir });

  await writeFile(join(dir, "a.txt"), "one\nstaged line\n", "utf8");
  await run("git", ["add", "-A"], { cwd: dir });
  await writeFile(join(dir, "a.txt"), "one\nstaged line\nunstaged line\n", "utf8");

  const diff = await gitWorkspaceDiff(dir);
  assert.match(diff, /diff --git a\/a\.txt b\/a\.txt/);
  assert.ok(diff.indexOf("+staged line") !== -1, diff);
  assert.ok(diff.indexOf("+unstaged line") !== -1, diff);
  assert.ok(diff.indexOf("+staged line") < diff.indexOf("+unstaged line"), diff);
});

test("gitWorkspaceDiff is empty for a clean tree and for untracked files only", async (t) => {
  const dir = await repo(t);
  await writeFile(join(dir, "a.txt"), "one\n", "utf8");
  await run("git", ["add", "-A"], { cwd: dir });
  await run("git", ["commit", "-q", "-m", "first"], { cwd: dir });
  assert.equal(await gitWorkspaceDiff(dir), "");

  await writeFile(join(dir, "new.txt"), "untracked\n", "utf8");
  assert.equal(await gitWorkspaceDiff(dir), "");
});

test("gitWorkspaceDiff shows a staged file before the first commit", async (t) => {
  const dir = await repo(t);
  await writeFile(join(dir, "a.txt"), "first ever\n", "utf8");
  await run("git", ["add", "-A"], { cwd: dir });
  const diff = await gitWorkspaceDiff(dir);
  assert.match(diff, /\+first ever/);
});
