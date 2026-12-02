import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runShell } from "./exec.js";

/** The sandbox hands `runShell` an argv; it must not go through a shell again. */
test("an argv is spawned directly, with no shell interpretation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "roan-exec-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const result = await runShell({
    command: "",
    argv: ["/bin/echo", "$HOME and * stay literal"],
    workspace: dir,
    cwd: dir,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.output.trim(), "$HOME and * stay literal");
});

test("a non-zero exit is reported, not thrown", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "roan-exec-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const result = await runShell({ command: "exit 3", workspace: dir, cwd: dir });
  assert.equal(result.exitCode, 3);
});

test("an empty argv is refused", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "roan-exec-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  // The empty argv is refused before a promise is even created.
  assert.throws(() => runShell({ command: "", argv: [], workspace: dir, cwd: dir }), /non-empty/);
});
