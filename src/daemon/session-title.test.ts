import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanGeneratedTitle, mayReplaceTitle, titlePrompt } from "./session-title.js";

test("M08 a generated title is one short line, cleaned of decoration", () => {
  assert.equal(cleanGeneratedTitle("Port 7412 explained"), "Port 7412 explained");
  assert.equal(cleanGeneratedTitle('"Port 7412 explained."\nmore prose'), "Port 7412 explained");
  assert.equal(cleanGeneratedTitle("Title: **Backup drill**"), "Backup drill");
  assert.equal(cleanGeneratedTitle(""), null);
  assert.equal(cleanGeneratedTitle("   \n  "), null);
  assert.equal(
    cleanGeneratedTitle("this is a whole paragraph pretending to be a conversation title for sure"),
    null,
  );
  assert.equal(cleanGeneratedTitle("x".repeat(61)), null);
});

test("M08 the prompt clips the exchange and asks for the title only", () => {
  const prompt = titlePrompt("u".repeat(5_000), "a".repeat(5_000));
  assert.match(prompt, /at most six words/);
  assert.ok(prompt.length < 1_500, "the first exchange is clipped, not replayed whole");
});

test("M08 a generated title only replaces the untouched slice", () => {
  assert.equal(mayReplaceTitle("what does port 7412 do?", "what does port 7412 do?"), true);
  assert.equal(mayReplaceTitle("My own name", "what does port 7412 do?"), false);
});
