import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve as resolvePath } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { createGitTools, type ResolvePath } from "./git-tools.js";

const run = promisify(execFile);

const resolve: ResolvePath = (cwd, target) => {
  const value = typeof target === "string" && target.length > 0 ? target : ".";
  const full = resolvePath(cwd, value);
  const rel = relative(cwd, full);
  if (rel.startsWith("..")) throw new Error("outside the working directory");
  return full;
};

async function repo(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "roan-git-tools-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  await run("git", ["init", "-q"], { cwd: dir });
  await run("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  await run("git", ["config", "user.name", "Test"], { cwd: dir });
  return dir;
}

test("git_status reports the branch and untracked or staged files", async (t) => {
  const dir = await repo(t);
  await writeFile(join(dir, "a.txt"), "a", "utf8");
  const tools = new Map(createGitTools(resolve).map((tool) => [tool.name, tool]));

  const untracked = await tools.get("git_status")!.run({}, { cwd: dir });
  assert.match(untracked, /^\?\? a\.txt$/m);

  await run("git", ["add", "-A"], { cwd: dir });
  const staged = await tools.get("git_status")!.run({}, { cwd: dir });
  assert.match(staged, /^A  a\.txt$/m);
});

test("git_diff shows the change and git_log the commit", async (t) => {
  const dir = await repo(t);
  await writeFile(join(dir, "a.txt"), "one\n", "utf8");
  await run("git", ["add", "-A"], { cwd: dir });
  await run("git", ["commit", "-q", "-m", "first"], { cwd: dir });
  const tools = new Map(createGitTools(resolve).map((tool) => [tool.name, tool]));

  const log = await tools.get("git_log")!.run({ limit: 5 }, { cwd: dir });
  assert.match(log, /first/);

  await writeFile(join(dir, "a.txt"), "one\ntwo\n", "utf8");
  const diff = await tools.get("git_diff")!.run({}, { cwd: dir });
  assert.match(diff, /\+two/);
});
