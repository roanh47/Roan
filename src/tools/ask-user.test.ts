import assert from "node:assert/strict";
import test from "node:test";

import { createAskUserTool, type AskRequest } from "./ask-user.js";

/** The tool is a question with a promise: it waits, it does not guess. */
test("ask_user returns the owner's answer and trims the options", async () => {
  const asked: AskRequest[] = [];
  const tool = createAskUserTool(async (request) => {
    asked.push(request);
    return "the second one";
  });
  const answer = await tool.run(
    { question: "Which project?", options: ["first", "", 42, "second"] },
    { cwd: "/tmp" },
  );
  assert.equal(answer, "the owner answered: the second one");
  assert.deepEqual(asked[0]?.options, ["first", "second"]);
});

test("a skipped or timed-out question says so instead of inventing an answer", async () => {
  const tool = createAskUserTool(async () => null);
  const answer = await tool.run({ question: "Which project?" }, { cwd: "/tmp" });
  assert.match(answer, /did not answer/);
});

test("an empty question is refused before asking anyone", async () => {
  let called = false;
  const tool = createAskUserTool(async () => {
    called = true;
    return "x";
  });
  await assert.rejects(() => tool.run({ question: "   " }, { cwd: "/tmp" }), /needs a question/);
  assert.equal(called, false);
});
