import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { allTools, setAgentHome, setFullDiskAccess } from "../tools.js";
import type { Tool } from "../types.js";

/**
 * The prompt says the agent home is the owner's to change in the app; these
 * tests walk the real registered tools to prove the file tools enforce it,
 * even with full-disk access on.
 */
async function withHome(fn: (home: string, tool: (name: string) => Tool) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "roan-home-"));
  const home = path.join(root, ".Roan");
  await fs.mkdir(path.join(home, "workspace"), { recursive: true });
  await fs.mkdir(path.join(home, "synced-workspace"), { recursive: true });
  await fs.mkdir(path.join(home, "skills"), { recursive: true });
  await fs.writeFile(path.join(home, "SOUL.md"), "soul\n", "utf8");
  await fs.writeFile(path.join(home, "config.json"), "{}\n", "utf8");
  setAgentHome(home);
  setFullDiskAccess(true);
  try {
    const tools = new Map(allTools().map((tool) => [tool.name, tool]));
    await fn(home, (name) => {
      const tool = tools.get(name);
      assert.ok(tool, `tool ${name} is not registered`);
      return tool;
    });
  } finally {
    setAgentHome(null);
    setFullDiskAccess(false);
    await fs.rm(root, { recursive: true, force: true });
  }
}

describe("home-file write protection", () => {
  it("refuses writes, edits, deletes and mkdir in the home, even with full disk", async () => {
    await withHome(async (home, tool) => {
      const ctx = { cwd: path.join(home, "synced-workspace") };
      await assert.rejects(
        tool("write_file").run({ path: "../SOUL.md", content: "changed" }, ctx),
        /agent home/,
      );
      await assert.rejects(
        tool("write_file").run({ path: path.join(home, "config.json"), content: "{}" }, ctx),
        /agent home/,
      );
      await assert.rejects(
        tool("edit_file").run({ path: "../SOUL.md", old_text: "soul", new_text: "changed" }, ctx),
        /agent home/,
      );
      await assert.rejects(
        tool("delete_path").run({ path: "../SOUL.md", confirm: true }, ctx),
        /agent home/,
      );
      await assert.rejects(tool("mkdir").run({ path: "../skills/new" }, ctx), /agent home/);
      await assert.rejects(
        tool("move_path").run({ from: "../SOUL.md", to: "stolen.md" }, ctx),
        /agent home/,
      );
      assert.equal(await fs.readFile(path.join(home, "SOUL.md"), "utf8"), "soul\n");
    });
  });

  it("still allows both workspaces and reading the home", async () => {
    await withHome(async (home, tool) => {
      const ctx = { cwd: path.join(home, "synced-workspace") };
      await tool("write_file").run({ path: "note.md", content: "hi" }, ctx);
      await tool("write_file").run({ path: "../workspace/build.txt", content: "hi" }, ctx);
      assert.equal(await fs.readFile(path.join(home, "synced-workspace", "note.md"), "utf8"), "hi");
      assert.equal(await fs.readFile(path.join(home, "workspace", "build.txt"), "utf8"), "hi");
      assert.equal(await tool("read_file").run({ path: "../SOUL.md" }, ctx), "soul\n");
    });
  });

  it("a symlink from the workspace into the home does not slip past", async () => {
    await withHome(async (home, tool) => {
      const ctx = { cwd: path.join(home, "synced-workspace") };
      await fs.symlink(home, path.join(home, "synced-workspace", "door"));
      await assert.rejects(
        tool("write_file").run({ path: "door/SOUL.md", content: "changed" }, ctx),
        /agent home/,
      );
      assert.equal(await fs.readFile(path.join(home, "SOUL.md"), "utf8"), "soul\n");
    });
  });
});
