import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runHooks } from "./run.js";

/**
 * A18: the spawner itself. The turn-level firing is walked in
 * tests/walking-tools.test.ts (T63); here the contract is env, cwd, order,
 * failure reporting and the timeout kill.
 */

async function folder(): Promise<string> {
  return mkdtemp(join(tmpdir(), "roan-hooks-"));
}

describe("hook spawner", () => {
  it("runs commands in order, in the cwd, with the point and extras in env", async () => {
    const cwd = await folder();
    try {
      const results = await runHooks(
        {
          before_tool: [
            "printf '%s %s %s\\n' \"$ROAN_HOOK\" \"$ROAN_TOOL\" \"$ROAN_SESSION\" >> seen.txt",
            "printf 'second\\n' >> seen.txt",
          ],
        },
        "before_tool",
        { cwd, extra: { ROAN_TOOL: "read_file", ROAN_SESSION: "s-1" } },
      );
      assert.deepEqual(
        results.map((result) => result.exitCode),
        [0, 0],
      );
      assert.equal(await readFile(join(cwd, "seen.txt"), "utf8"), "before_tool read_file s-1\nsecond\n");
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("reports a failing hook with its output and still runs the next one", async () => {
    const cwd = await folder();
    try {
      const results = await runHooks(
        { turn_end: ["echo out; echo err >&2; exit 3", "echo after"] },
        "turn_end",
        { cwd },
      );
      assert.equal(results[0]?.exitCode, 3);
      assert.match(results[0]?.output ?? "", /out/);
      assert.match(results[0]?.output ?? "", /err/);
      assert.equal(results[1]?.exitCode, 0);
      assert.match(results[1]?.output ?? "", /after/);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("kills a hook that outlives its timeout instead of hanging the turn", async () => {
    const cwd = await folder();
    try {
      const started = Date.now();
      const results = await runHooks({ turn_start: ["sleep 30"] }, "turn_start", { cwd }, 150);
      assert.ok(Date.now() - started < 5_000, "the timeout, not the sleep, ends the hook");
      assert.notEqual(results[0]?.exitCode, 0);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("no config, no point, no commands: nothing runs", async () => {
    const cwd = await folder();
    try {
      assert.deepEqual(await runHooks(null, "turn_start", { cwd }), []);
      assert.deepEqual(await runHooks({}, "turn_start", { cwd }), []);
      assert.deepEqual(await runHooks({ turn_end: [] }, "turn_end", { cwd }), []);
      assert.deepEqual(await runHooks({ turn_end: ["echo no"] }, "turn_start", { cwd }), []);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
