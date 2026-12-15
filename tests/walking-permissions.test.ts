/**
 * Permission modes walking: the preset is set through the frame the Settings
 * screen sends, and the gate bites in a real turn — ask mode questions an
 * edit, accept-edits lets the same edit through, open (the default) asks
 * nothing. A dangerous shell line asks even in open.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { lastText, startWalkingDaemon, toolThenAnswer } from "./walking-harness.js";

const DISTIL = { chunks: [{ content: "[]" }] };

test("ask mode questions an edit; the answer lets it run", async () => {
  const daemon = await startWalkingDaemon([
    ...toolThenAnswer("write_file", { path: "asked.txt", content: "with permission\n" }, "Written."),
    DISTIL,
  ]);
  try {
    const before = await daemon.request<{ ok: boolean; mode: string }>("permission_mode");
    assert.deepEqual(before, { ok: true, mode: "open" });
    const set = await daemon.request<{ ok: boolean; mode: string }>("permission_mode", { mode: "ask" });
    assert.deepEqual(set, { ok: true, mode: "ask" });
    const refused = await daemon.request<{ ok: boolean; error: string }>("permission_mode", { mode: "bypass" });
    assert.equal(refused.ok, false);

    daemon.say("write the file");
    const request = await daemon.waitEvent(
      (event) => event.type === "approval_request",
      "the ask-mode approval request",
    );
    assert.equal((request.data as { tool?: string }).tool, "write_file");
    const req = (request.data as { req?: string }).req;
    assert.ok(req !== undefined);
    await daemon.request("tool_approve", { approval: req, allow: true });
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Written.");
    assert.equal(await readFile(join(daemon.paths.syncedWorkspace, "asked.txt"), "utf8"), "with permission\n");
  } finally {
    await daemon.close();
  }
});

test("accept-edits lets an edit through without asking", async () => {
  const daemon = await startWalkingDaemon([
    ...toolThenAnswer("write_file", { path: "free.txt", content: "no question\n" }, "Done."),
    DISTIL,
  ]);
  try {
    await daemon.request("permission_mode", { mode: "accept-edits" });
    daemon.say("write the file");
    await daemon.waitIdle();
    assert.equal(daemon.events().filter((event) => event.type === "approval_request").length, 0);
    assert.equal(await readFile(join(daemon.paths.syncedWorkspace, "free.txt"), "utf8"), "no question\n");
  } finally {
    await daemon.close();
  }
});
