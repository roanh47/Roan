/**
 * M08 walking test: a model-generated conversation title. Real socket
 * frames into the real daemon, a stub model. The background slot names the
 * conversation after its first turn; without a background slot no extra
 * call is made and the free slice title stays.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { readSessions } from "../src/chain/sessions.js";
import { startWalkingDaemon } from "./walking-harness.js";

const DISTIL = { chunks: [{ content: "[]" }] };
const answer = (text: string) => ({ chunks: [{ content: text }] });

test("M08 the background model names a new conversation after its first turn", async () => {
  const daemon = await startWalkingDaemon([
    answer("Port 7412 is the control socket."),
    answer('"Control socket port."'),
    DISTIL,
    answer("Second answer."),
    DISTIL,
  ]);
  try {
    const saved = await daemon.request<{ ok?: boolean }>("auxiliary", {
      slot: "background",
      model: "bg-stub",
    });
    assert.equal(saved.ok, true);
    daemon.say("what does port 7412 actually do on this machine, in detail please?");
    await daemon.waitIdle();
    const index = readSessions(daemon.events());
    assert.equal(index.sessions[0]?.title, "Control socket port");
    const models = daemon.stub.requests.map(
      (request) => (request.body as { model?: unknown } | null)?.model,
    );
    assert.deepEqual(models, ["stub-model", "bg-stub", "bg-stub"], "turn, title, distil");
    // The title call asked for a title, not a replay of the conversation.
    assert.match(JSON.stringify(daemon.stub.requests[1]?.body), /at most six words/);

    // A second turn does not rename it again.
    daemon.say("and the peer port?");
    await daemon.waitIdle();
    assert.equal(readSessions(daemon.events()).sessions[0]?.title, "Control socket port");
    assert.equal(daemon.stub.requests.length, 5, "second turn + distil only");
  } finally {
    await daemon.close();
  }
});

test("M08 without a background model the slice title stays and nothing extra is billed", async () => {
  const daemon = await startWalkingDaemon([answer("An answer."), DISTIL]);
  try {
    daemon.say("what does port 7412 actually do?");
    await daemon.waitIdle();
    assert.equal(
      readSessions(daemon.events()).sessions[0]?.title,
      "what does port 7412 actually do?",
    );
    assert.equal(daemon.stub.requests.length, 2, "the turn and the distil, no title call");
  } finally {
    await daemon.close();
  }
});
