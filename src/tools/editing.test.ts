import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Tool } from "../types.js";
import {
  parseEditingSettings,
  postEditCommandLine,
  readOnlyMatches,
  readOnlyViolation,
} from "./editing.js";
import { guardTool } from "./guard.js";

describe("parseEditingSettings", () => {
  it("keeps a command and deduped patterns, drops junk", () => {
    assert.deepEqual(
      parseEditingSettings({ postEditCommand: " npm test ", readOnlyPaths: ["*.lock", "*.lock", 7, ""] }),
      { postEditCommand: "npm test", readOnlyPaths: ["*.lock"] },
    );
    assert.deepEqual(parseEditingSettings("nope"), { postEditCommand: "", readOnlyPaths: [] });
    assert.deepEqual(parseEditingSettings(undefined), { postEditCommand: "", readOnlyPaths: [] });
  });
});

describe("readOnlyMatches", () => {
  it("matches names at any depth, folders, and ** patterns", () => {
    assert.equal(readOnlyMatches("*.lock", "a/b/yarn.lock"), true);
    assert.equal(readOnlyMatches("*.lock", "a/b/yarn.lockx"), false);
    assert.equal(readOnlyMatches("generated", "src/generated/api.ts"), true);
    assert.equal(readOnlyMatches("docs/", "docs/guide.md"), true);
    assert.equal(readOnlyMatches("src/**/*.snap", "src/a/b/x.snap"), true);
    assert.equal(readOnlyMatches("src/*.ts", "src/a/x.ts"), false);
    assert.equal(readOnlyMatches("src/*.ts", "src/x.ts"), true);
  });
});

describe("readOnlyViolation", () => {
  const settings = { postEditCommand: "", readOnlyPaths: ["locked/**", "*.lock"] };
  it("binds mutating file tools and both ends of a move", () => {
    assert.match(readOnlyViolation(settings, "write_file", { path: "locked/a.txt" }, "/w") ?? "", /read-only/);
    assert.match(readOnlyViolation(settings, "move_path", { from: "a.txt", to: "yarn.lock" }, "/w") ?? "", /yarn\.lock/);
    assert.equal(readOnlyViolation(settings, "read_file", { path: "locked/a.txt" }, "/w"), null);
    assert.equal(readOnlyViolation(settings, "run_shell", { command: "rm locked/a" }, "/w"), null);
    assert.equal(readOnlyViolation(settings, "write_file", { path: "free.txt" }, "/w"), null);
  });
});

describe("guard editing rules", () => {
  const writeTool = (dir: string): Tool => ({
    name: "write_file",
    description: "write",
    parameters: { type: "object", properties: {} },
    async run(args) {
      await writeFile(join(dir, String(args["path"])), String(args["content"] ?? ""));
      return "written";
    },
  });
  const allow = async (): Promise<"allow"> => "allow";

  it("refuses a read-only write before the tool runs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "roan-editing-"));
    const guarded = guardTool(writeTool(dir), {
      ask: false,
      askPermission: allow,
      editing: { postEditCommand: "", readOnlyPaths: ["locked/**"] },
    });
    await assert.rejects(guarded.run({ path: "locked/a.txt", content: "x" }, { cwd: dir }), /read-only/);
  });

  it("runs the post-edit command and appends its verdict, failure included", async () => {
    const dir = await mkdtemp(join(tmpdir(), "roan-editing-"));
    const ok = guardTool(writeTool(dir), {
      ask: false,
      askPermission: allow,
      editing: { postEditCommand: "echo checked {file}", readOnlyPaths: [] },
    });
    const out = await ok.run({ path: "a.txt", content: "hello" }, { cwd: dir });
    assert.match(out, /written/);
    assert.match(out, /post-edit check: echo checked 'a\.txt' — exit 0/);
    assert.match(out, /checked a\.txt/);
    assert.equal(await readFile(join(dir, "a.txt"), "utf8"), "hello");

    const failing = guardTool(writeTool(dir), {
      ask: false,
      askPermission: allow,
      editing: { postEditCommand: "echo broken >&2; exit 3", readOnlyPaths: [] },
    });
    const failed = await failing.run({ path: "b.txt", content: "x" }, { cwd: dir });
    assert.match(failed, /exit 3/);
    assert.match(failed, /broken/);
  });

  it("quotes the edited file for the shell", () => {
    assert.equal(postEditCommandLine("fmt {file}", "a'b.ts"), "fmt 'a'\\''b.ts'");
    assert.equal(postEditCommandLine("npm test", "a.ts"), "npm test");
  });
});
