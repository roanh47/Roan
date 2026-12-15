/**
 * C33 walking: an `@file` mention typed in the composer reaches the model
 * with the file's content, while the chain keeps the line as typed.
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { readSessions, sessionMessages } from "../src/chain/sessions.js";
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


test("C01 editing a sent message branches from just before it", async () => {
  const daemon = await startWalkingDaemon([
    { chunks: [{ content: "Original answer." }] },
    { chunks: [{ content: "[]" }] },
    { chunks: [{ content: "Edited answer." }] },
    { chunks: [{ content: "[]" }] },
  ]);
  try {
    daemon.seed("session", { id: "s-edit", title: "Edit" });
    daemon.say("original question", "s-edit");
    await daemon.waitIdle();
    const original = daemon.events().find((event) => event.type === "message");
    assert.ok(original !== undefined);

    const reply = await daemon.request<{ ok?: boolean; session?: string }>("edit_branch", {
      session: "s-edit",
      seq: original.seq,
      text: "edited question",
    });
    assert.equal(reply.ok, true);
    assert.ok(reply.session !== undefined && reply.session !== "s-edit");
    await daemon.waitEvent(
      (event) => event.type === "assistant" && JSON.stringify(event.data).includes("Edited answer."),
      "the branch answer",
    );
    await daemon.waitIdle();

    // The original conversation is untouched; the branch opens with the edit.
    assert.deepEqual(sessionMessages(daemon.events(), "s-edit"), [
      { role: "user", text: "original question" },
      { role: "assistant", text: "Original answer." },
    ]);
    assert.deepEqual(sessionMessages(daemon.events(), reply.session ?? ""), [
      { role: "user", text: "edited question" },
      { role: "assistant", text: "Edited answer." },
    ]);
    const branch = readSessions(daemon.events()).sessions.find((entry) => entry.id === reply.session);
    assert.deepEqual(branch?.branchOf, { session: "s-edit", seq: original.seq - 1 });
    // The model on the branch never saw the original wording.
    const branchBody = JSON.stringify(daemon.stub.requests.at(-2)?.body);
    assert.match(branchBody, /edited question/);
    assert.doesNotMatch(branchBody, /original question/);

    const refused = await daemon.request<{ ok?: boolean }>("edit_branch", {
      session: "s-edit",
      seq: 999_999,
      text: "nowhere",
    });
    assert.equal(refused.ok, false);
  } finally {
    await daemon.close();
  }
});
