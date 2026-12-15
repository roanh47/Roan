import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { withTempDir } from "../testing/temp-dir.js";
import { expandFileMentions, parseFileMentions } from "./file-mentions.js";

test("mentions parse as words, quoted paths keep spaces, emails are not mentions", () => {
  const mentions = parseFileMentions('mail roan@example.com about @notes/todo.md, and @"my file.txt" please');
  assert.deepEqual(
    mentions.map((mention) => mention.path),
    ["notes/todo.md", "my file.txt"],
  );
});

test("a mention inserts the file content and reports the path", async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, "note.txt"), "the content\n", "utf8");
    const result = await expandFileMentions("read @note.txt please", { roots: [dir], node: "here" });
    assert.deepEqual(result.expanded, ["note.txt"]);
    assert.match(result.prompt, /<file path="note\.txt">\nthe content\n\n<\/file>/);
    assert.match(result.prompt, /please$/);
  }, "roan-mention-");
});

test("a missing or escaping file is noted, never invented or read", async () => {
  await withTempDir(async (dir) => {
    const root = join(dir, "workspace");
    await mkdir(root);
    await writeFile(join(dir, "secret.txt"), "outside\n", "utf8");
    const missing = await expandFileMentions("read @nope.txt", { roots: [root], node: "here" });
    assert.match(missing.prompt, /not found in the workspace/);
    const escaping = await expandFileMentions("read @../secret.txt", { roots: [root], node: "here" });
    assert.match(escaping.prompt, /outside the workspace/);
    assert.doesNotMatch(escaping.prompt, /outside\n</);
  }, "roan-mention-");
});

test("a mention addressed to another node is not read from this disk", async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, "note.txt"), "local copy\n", "utf8");
    const result = await expandFileMentions("read @pc:note.txt", {
      roots: [dir],
      node: "phone",
      nodes: [{ node: "pc", name: "pc" }],
    });
    assert.deepEqual(result.expanded, []);
    assert.match(result.prompt, /file on node pc/);
    assert.doesNotMatch(result.prompt, /local copy/);
    const own = await expandFileMentions("read @phone:note.txt", {
      roots: [dir],
      node: "phone",
      nodes: [{ node: "pc", name: "pc" }],
    });
    assert.deepEqual(own.expanded, ["note.txt"]);
  }, "roan-mention-");
});

test("an addressed mention is fetched from its node when a fetcher is wired", async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, "note.txt"), "local copy\n", "utf8");
    const calls: [string, string][] = [];
    const result = await expandFileMentions("read @pc:note.txt", {
      roots: [dir],
      node: "phone",
      nodes: [{ node: "pc", name: "pc" }],
      fetchRemote: async (node, path) => {
        calls.push([node, path]);
        return "from the pc\n";
      },
    });
    assert.deepEqual(calls, [["pc", "note.txt"]]);
    assert.deepEqual(result.expanded, ["pc:note.txt"]);
    assert.match(result.prompt, /<file path="pc:note\.txt">\nfrom the pc\n\n<\/file>/);
    assert.doesNotMatch(result.prompt, /local copy/);
  }, "roan-mention-");
});

test("a failed remote fetch is noted with the reason, never invented", async () => {
  const result = await expandFileMentions("read @pc:note.txt", {
    roots: [],
    node: "phone",
    nodes: [{ node: "pc", name: "pc" }],
    fetchRemote: async () => {
      throw new Error("pc did not answer read_file within the wait");
    },
  });
  assert.deepEqual(result.expanded, []);
  assert.match(result.prompt, /could not be read on node pc \(pc did not answer/);
});
