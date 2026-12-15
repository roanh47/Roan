import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Tool } from "../types.js";
import { allTools, setAgentHome, setFullDiskAccess } from "../tools.js";
import { detectSandbox } from "../safety/sandbox.js";

/**
 * A12: the file tools through the real `allTools()` resolver — the workspace
 * policy and the home-write protection the daemon actually wires, not the
 * fake resolver of file-tools.test.ts.
 *
 * T13/T15: the `ROAN_SANDBOX=1` branch of run_shell. On a host with a
 * wrapper the command runs confined; on a host without one it refuses.
 * Either way it never silently runs free.
 */

function tool(name: string): Tool {
  const found = allTools().find((entry) => entry.name === name);
  assert.ok(found !== undefined, `allTools() offers ${name}`);
  return found;
}

describe("file tools through allTools()", () => {
  it("writes, reads, lists and edits inside the workspace", async () => {
    const home = await mkdtemp(join(tmpdir(), "roan-all-tools-"));
    const cwd = join(home, "synced-workspace");
    await mkdir(cwd, { recursive: true });
    setAgentHome(home);
    setFullDiskAccess(false);
    try {
      const written = await tool("write_file").run(
        { path: "notes/todo.md", content: "first\nsecond\n" },
        { cwd },
      );
      assert.match(written, /written: notes\/todo\.md/);
      assert.equal(await tool("read_file").run({ path: "notes/todo.md" }, { cwd }), "first\nsecond\n");
      assert.match(await tool("list_dir").run({ path: "." }, { cwd }), /notes\//);
      assert.match(
        await tool("edit_file").run(
          { path: "notes/todo.md", old_text: "second", new_text: "done" },
          { cwd },
        ),
        /done/,
      );
      assert.equal(await readFile(join(cwd, "notes", "todo.md"), "utf8"), "first\ndone\n");
    } finally {
      setAgentHome(null);
      await rm(home, { recursive: true, force: true });
    }
  });

  it("refuses paths outside the workspace and writes into the agent home", async () => {
    const home = await mkdtemp(join(tmpdir(), "roan-all-tools-"));
    const cwd = join(home, "synced-workspace");
    await mkdir(cwd, { recursive: true });
    await writeFile(join(home, "config.json"), "{}", "utf8");
    setAgentHome(home);
    setFullDiskAccess(false);
    try {
      await assert.rejects(tool("read_file").run({ path: "../config.json" }, { cwd }), /escapes the workspace/);
      await assert.rejects(
        tool("write_file").run({ path: join(home, "config.json"), content: "x" }, { cwd }),
        /escapes the workspace|agent home/,
      );
      await assert.rejects(
        tool("write_file").run({ path: "../secrets/token", content: "x" }, { cwd }),
        /escapes the workspace|protected|agent home/,
      );
      assert.equal(await readFile(join(home, "config.json"), "utf8"), "{}");
    } finally {
      setAgentHome(null);
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("run_shell sandbox branch (ROAN_SANDBOX=1)", () => {
  it("confines the command, or refuses honestly when no wrapper exists", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "roan-sandbox-"));
    const outside = join(tmpdir(), `roan-sandbox-escape-${String(process.pid)}.txt`);
    await rm(outside, { force: true });
    process.env["ROAN_SANDBOX"] = "1";
    try {
      const detection = detectSandbox();
      const command = `echo sandboxed; echo escape > ${outside}; echo done`;
      if (!detection.supported) {
        await assert.rejects(tool("run_shell").run({ command }, { cwd }), /sandbox requested.*unavailable/);
      } else {
        // Detection is presence, not a self-test: a wrapper that is
        // installed but cannot run on this host (bwrap without user
        // namespaces, say) fails the command loudly. Both outcomes prove
        // the branch; a quiet unsandboxed success would not.
        try {
          const output = await tool("run_shell").run({ command }, { cwd });
          assert.match(output, /sandboxed/);
          assert.match(output, /done/);
        } catch (error) {
          assert.match(error instanceof Error ? error.message : String(error), /bwrap|sandbox|landlock/i);
        }
      }
      // Confined or refused: the host path outside the workspace is untouched.
      await assert.rejects(access(outside));
    } finally {
      delete process.env["ROAN_SANDBOX"];
      await rm(cwd, { recursive: true, force: true });
      await rm(outside, { force: true });
    }
  });
});
