/**
 * Editing rules walking: the frame the Tools screen sends saves the
 * post-edit check and the read-only patterns, and both bite in a real
 * turn — a write under a read-only pattern is refused before it lands,
 * and a free write carries the check command's verdict in its result.
 */
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { lastText, startWalkingDaemon, toolThenAnswer } from "./walking-harness.js";

const DISTIL = { chunks: [{ content: "[]" }] };

function toolResults(events: readonly { type: string; data: unknown }[]): string {
  return events
    .filter((event) => event.type === "tool_result")
    .map((event) => JSON.stringify(event.data))
    .join("\n");
}

test("editing rules set by frame refuse a read-only write and check a free one", async () => {
  const daemon = await startWalkingDaemon([
    ...toolThenAnswer("write_file", { path: "locked/secret.txt", content: "no\n" }, "Refused, noted."),
    DISTIL,
    ...toolThenAnswer("write_file", { path: "free.txt", content: "yes\n" }, "Written and checked."),
    DISTIL,
  ]);
  try {
    const before = await daemon.request<{ ok: boolean; editing: unknown }>("editing_rules");
    assert.deepEqual(before.editing, { postEditCommand: "", readOnlyPaths: [] });
    const set = await daemon.request<{ ok: boolean; editing: unknown }>("editing_rules", {
      postEditCommand: "echo checked {file}",
      readOnlyPaths: ["locked/**"],
    });
    assert.deepEqual(set.editing, { postEditCommand: "echo checked {file}", readOnlyPaths: ["locked/**"] });
    const refused = await daemon.request<{ ok: boolean }>("editing_rules", { readOnlyPaths: "locked/**" });
    assert.equal(refused.ok, false);

    daemon.say("write the locked file");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Refused, noted.");
    await assert.rejects(access(join(daemon.paths.syncedWorkspace, "locked/secret.txt")));
    assert.match(toolResults(daemon.events()), /read-only by the owner's editing rules/);

    daemon.say("write the free file");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Written and checked.");
    assert.equal(await readFile(join(daemon.paths.syncedWorkspace, "free.txt"), "utf8"), "yes\n");
    assert.match(toolResults(daemon.events()), /post-edit check: echo checked 'free\.txt' — exit 0/);
  } finally {
    await daemon.close();
  }
});
