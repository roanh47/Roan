/**
 * Walking tests for turn shapes (truth C08, C15, C16, C28, C34, C44, A01,
 * A03, A28): real socket frames into the real daemon, a stub model, and the
 * chain as the record. Nothing here calls a handler directly.
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { readSessions, sessionMessages } from "../src/chain/sessions.js";
import { lastText, startWalkingDaemon, toolThenAnswer } from "./walking-harness.js";

/** The memory distil after every turn is one more model call; feed it "[]". */
const DISTIL = { chunks: [{ content: "[]" }] };
const answer = (text: string) => ({ chunks: [{ content: text }] });

test("C08 ask_user blocks the turn, the answer frame resumes it", async () => {
  const daemon = await startWalkingDaemon([
    ...toolThenAnswer("ask_user", { question: "Which folder?", options: ["a", "b"] }, "Using folder b."),
    DISTIL,
  ]);
  try {
    daemon.say("tidy the folder");
    const ask = await daemon.waitFrame((frame) => frame["t"] === "ask_user", "the ask_user card");
    assert.equal(ask["question"], "Which folder?");
    assert.deepEqual(ask["options"], ["a", "b"]);
    // Blocked: no answer and no turn_end while the owner has not answered.
    assert.equal(lastText(daemon.events(), "assistant"), null);
    const reply = await daemon.request<{ ok?: boolean }>("user_answer", { id: ask["id"], answer: "b" });
    assert.equal(reply.ok, true);
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Using folder b.");
    const result = daemon.events().find((event) => event.type === "tool_result");
    assert.match(JSON.stringify(result?.data), /the owner answered: b/);
  } finally {
    await daemon.close();
  }
});

test("A28 stop aborts a turn waiting on ask_user, and the next turn runs", async () => {
  const daemon = await startWalkingDaemon([
    { chunks: [{ id: "call-ask", name: "ask_user", arguments: JSON.stringify({ question: "Sure?" }) }] },
    DISTIL,
    answer("Second turn answered."),
    DISTIL,
  ]);
  try {
    daemon.say("ask me something");
    await daemon.waitFrame((frame) => frame["t"] === "ask_user", "the ask_user card");
    const reply = await daemon.request<{ ok?: boolean }>("cancel_turn");
    assert.equal(reply.ok, true);
    await daemon.waitIdle("the stopped turn to close");
    assert.equal(lastText(daemon.events(), "assistant"), null, "a stopped turn answers nothing");
    assert.ok(
      daemon.events().some(
        (event) => event.type === "error" && JSON.stringify(event.data).includes("stopped by you"),
      ),
      "the chain says the owner stopped it",
    );
    daemon.say("now answer normally");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Second turn answered.");
  } finally {
    await daemon.close();
  }
});

test("C16 a message typed mid-turn queues and is handed to the next turn", async () => {
  const daemon = await startWalkingDaemon([
    ...toolThenAnswer("ask_user", { question: "Ready?" }, "First answer."),
    DISTIL,
    answer("Queued answer."),
    DISTIL,
  ]);
  try {
    daemon.say("first question");
    const ask = await daemon.waitFrame((frame) => frame["t"] === "ask_user", "the ask_user card");
    daemon.say("queued question");
    const queued = await daemon.waitFrame(
      (frame) => frame["t"] === "queue" && JSON.stringify(frame["items"]).includes("queued question"),
      "the queue strip frame",
    );
    assert.deepEqual(queued["items"], ["queued question"]);
    await daemon.request("user_answer", { id: ask["id"], answer: "yes" });
    await daemon.waitIdle();
    const assistants = daemon
      .events()
      .filter((event) => event.type === "assistant")
      .map((event) => (event.data as { text?: string }).text);
    assert.deepEqual(assistants, ["First answer.", "Queued answer."]);
    const messages = daemon
      .events()
      .filter((event) => event.type === "message")
      .map((event) => (event.data as { text?: string }).text);
    assert.deepEqual(messages, ["first question", "queued question"]);
  } finally {
    await daemon.close();
  }
});

test("A01/A03 approval is asked, learned, and suppresses the next ask", async () => {
  const daemon = await startWalkingDaemon([
    ...toolThenAnswer("read_file", { path: "note.txt" }, "Read it once."),
    DISTIL,
    ...toolThenAnswer("read_file", { path: "note.txt" }, "Read it twice."),
    DISTIL,
  ]);
  try {
    await writeFile(join(daemon.paths.syncedWorkspace, "note.txt"), "the note\n", "utf8");
    daemon.seed("session", { id: "s-approval", title: "Approval" });
    daemon.seed("tool_rule", { tool: "read_file", ask: true });
    daemon.say("read the note", "s-approval");
    const request = await daemon.waitEvent(
      (event) => event.type === "approval_request",
      "the approval request event",
    );
    const req = (request.data as { req?: string }).req;
    assert.ok(req !== undefined && req.length > 0);
    // The card belongs to the conversation that asked, and only there.
    assert.equal((request.data as { session?: string }).session, "s-approval");
    const reply = await daemon.request<{ ok?: boolean; learned?: boolean }>("tool_approve", {
      approval: req,
      allow: true,
    });
    assert.deepEqual({ ok: reply.ok, learned: reply.learned }, { ok: true, learned: true });
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Read it once.");
    const learned = daemon.events().find((event) => event.type === "tool_approval");
    assert.equal((learned?.data as { decision?: string }).decision, "allow");
    assert.equal((learned?.data as { session?: string }).session, "s-approval");

    daemon.say("read it again", "s-approval");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Read it twice.");
    assert.equal(
      daemon.events().filter((event) => event.type === "approval_request").length,
      1,
      "the learned allow suppresses the second ask",
    );
  } finally {
    await daemon.close();
  }
});

test("C34 a slash command saved by frame is expanded by the daemon", async () => {
  const daemon = await startWalkingDaemon([answer("Reviewed."), DISTIL]);
  try {
    const saved = await daemon.request<{ ok?: boolean }>("command_save", {
      name: "review",
      prompt: "Review $args carefully",
    });
    assert.equal(saved.ok, true);
    daemon.say("/review the parser");
    await daemon.waitIdle();
    const message = daemon.events().find((event) => event.type === "message");
    assert.equal((message?.data as { text?: string }).text, "Review the parser carefully");
    assert.equal((message?.data as { typed?: string }).typed, "/review the parser");
    assert.match(JSON.stringify(daemon.stub.requests[0]?.body), /Review the parser carefully/);
    assert.equal(lastText(daemon.events(), "assistant"), "Reviewed.");
  } finally {
    await daemon.close();
  }
});

test("C28 regenerate re-asks the question and keeps both answers", async () => {
  const daemon = await startWalkingDaemon([answer("First try."), DISTIL, answer("Second try."), DISTIL]);
  try {
    daemon.say("what is up?");
    await daemon.waitIdle();
    const first = daemon.events().find((event) => event.type === "assistant");
    assert.ok(first !== undefined);
    const reply = await daemon.request<{ ok?: boolean }>("regenerate", { seq: first.seq });
    assert.equal(reply.ok, true);
    await daemon.waitEvent(
      (event) => event.type === "assistant" && JSON.stringify(event.data).includes("Second try."),
      "the regenerated answer",
    );
    await daemon.waitIdle();
    const assistants = daemon
      .events()
      .filter((event) => event.type === "assistant")
      .map((event) => (event.data as { text?: string }).text);
    assert.deepEqual(assistants, ["First try.", "Second try."]);
    assert.ok(
      daemon.events().some(
        (event) =>
          event.type === "checkpoint" && (event.data as { label?: string }).label === "regenerate",
      ),
      "a checkpoint marks the seam",
    );
  } finally {
    await daemon.close();
  }
});

test("C15 a side question answers beside the conversation, not in it", async () => {
  const daemon = await startWalkingDaemon([answer("Main answer."), DISTIL, answer("Side answer."), DISTIL]);
  try {
    daemon.seed("session", { id: "s-main", title: "Main" });
    daemon.say("main question", "s-main");
    await daemon.waitIdle();
    const reply = await daemon.request<{ ok?: boolean; session?: string }>("side_question", {
      text: "quick aside?",
      session: "s-main",
    });
    assert.equal(reply.ok, true);
    assert.ok(reply.session?.startsWith("side:s-main:"));
    await daemon.waitEvent(
      (event) => event.type === "assistant" && JSON.stringify(event.data).includes("Side answer."),
      "the side answer",
    );
    await daemon.waitIdle();
    assert.deepEqual(sessionMessages(daemon.events(), "s-main"), [
      { role: "user", text: "main question" },
      { role: "assistant", text: "Main answer." },
    ]);
    assert.deepEqual(sessionMessages(daemon.events(), reply.session ?? ""), [
      { role: "user", text: "quick aside?" },
      { role: "assistant", text: "Side answer." },
    ]);
    assert.ok(
      !readSessions(daemon.events()).sessions.some((entry) => entry.id === reply.session),
      "the side session never reaches the drawer",
    );
  } finally {
    await daemon.close();
  }
});

test("C44 the compaction digest reaches the model request", async () => {
  const daemon = await startWalkingDaemon([
    answer("DIGEST-MARKER: the early part, condensed."),
    answer("Continued."),
    DISTIL,
  ]);
  try {
    daemon.seed("session", { id: "s-long", title: "Long" });
    for (let index = 0; index < 50; index++) {
      const marker = `marker-${String(index).padStart(2, "0")}-end`;
      daemon.seed(index % 2 === 0 ? "message" : "assistant", {
        text: `turn ${marker}`,
        session: "s-long",
      });
    }
    daemon.say("keep going", "s-long");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Continued.");
    const bodies = daemon.stub.requests.map((request) => JSON.stringify(request.body));
    assert.match(bodies[0] ?? "", /Summarise the first part/, "the older part is summarised first");
    const turnBody = bodies[1] ?? "";
    assert.match(turnBody, /DIGEST-MARKER/, "the digest rides in the turn request");
    assert.match(turnBody, /marker-49-end/, "the recent part rides along whole");
    assert.doesNotMatch(turnBody, /marker-00-end/, "the condensed part is not re-sent whole");
  } finally {
    await daemon.close();
  }
});

test("a resent message (same client id) runs one turn, not two", async () => {
  // The app resends a message whose echo it never saw — sent, then the
  // socket dropped. The chain event deduped by id already; the turn must
  // not run again for the resend.
  const daemon = await startWalkingDaemon([answer("Answered once."), DISTIL]);
  try {
    const frame = {
      t: "append",
      event: { id: "client-msg-1", type: "message", data: { text: "did that land" } },
    };
    daemon.send(frame);
    await daemon.waitIdle();
    daemon.send(frame);
    // Give a wrong second turn time to start, then prove it did not.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await daemon.waitIdle();
    const messages = daemon.events().filter((event) => event.type === "message");
    assert.equal(messages.length, 1);
    const assistants = daemon.events().filter((event) => event.type === "assistant");
    assert.equal(assistants.length, 1);
    assert.equal(lastText(daemon.events(), "assistant"), "Answered once.");
  } finally {
    await daemon.close();
  }
});
