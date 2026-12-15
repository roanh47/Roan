/**
 * C33 walking: an `@file` mention typed in the composer reaches the model
 * with the file's content, while the chain keeps the line as typed.
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { lastText, startWalkingDaemon } from "./walking-harness.js";

test("C33 @file inserts content into the turn, typed line preserved", async () => {
  const daemon = await startWalkingDaemon([
    { chunks: [{ content: "It says hello." }] },
    { chunks: [{ content: "[]" }] },
  ]);
  try {
    await writeFile(join(daemon.paths.syncedWorkspace, "greeting.txt"), "hello from the file\n", "utf8");
    daemon.say("what does @greeting.txt say?");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "It says hello.");
    const message = daemon.events().find((event) => event.type === "message");
    assert.equal((message?.data as { typed?: string }).typed, "what does @greeting.txt say?");
    assert.match((message?.data as { text?: string }).text ?? "", /hello from the file/);
    assert.match(JSON.stringify(daemon.stub.requests[0]?.body), /hello from the file/);
  } finally {
    await daemon.close();
  }
});
