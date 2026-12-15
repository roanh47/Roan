import assert from "node:assert/strict";
import { test } from "node:test";

import { latestCompaction } from "../chain/compaction.js";
import {
  contextMeter,
  estimateTokens,
  planCompaction,
  tokensAfterCompaction,
} from "./compact.js";
import type { PlainMessage } from "./condense.js";

function conversation(count: number, chars = 40): PlainMessage[] {
  return Array.from({ length: count }, (_, i) => ({
    role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
    content: `message ${String(i)} ${"x".repeat(chars)}`,
  }));
}

test("a short conversation has nothing to compact", () => {
  assert.equal(planCompaction(conversation(4), 0, null), null);
  assert.equal(planCompaction([], 0, null), null);
});

test("the plan keeps the recent tail whole and covers the rest", () => {
  const messages = conversation(20);
  const plan = planCompaction(messages, 0, null);
  assert.ok(plan !== null);
  assert.equal(plan.older.length, 12);
  assert.equal(plan.recent.length, 8);
  assert.equal(plan.covers, 12);
  assert.equal(plan.recent[0]?.content, messages[12]?.content);
  assert.ok(plan.tokensBefore > 0);
});

test("compacting again covers only the newly uncovered stretch", () => {
  const messages = conversation(24);
  const plan = planCompaction(messages, 12, "the first summary");
  assert.ok(plan !== null);
  assert.equal(plan.older.length, 4, "24 - 12 covered - 8 kept");
  assert.equal(plan.covers, 16);
  assert.equal(plan.older[0]?.content, messages[12]?.content);
  // Nothing new since the last compaction: no plan.
  assert.equal(planCompaction(conversation(16), 12, "the first summary"), null);
});

test("tokens after is the summary plus the kept tail, estimated", () => {
  const recent = conversation(2, 36);
  assert.equal(estimateTokens("x".repeat(41)), 11);
  assert.equal(tokensAfterCompaction("y".repeat(40), recent), 10 + estimateTokens(recent[0]!.content) * 2);
});

test("the meter prefers the measured prompt size and divides by the catalog window", () => {
  const meter = contextMeter({
    messages: conversation(20),
    summary: null,
    covers: 0,
    latestPromptTokens: 50_000,
    windowTokens: 200_000,
  });
  assert.deepEqual(meter, { usedTokens: 50_000, windowTokens: 200_000, percent: 25, estimated: false });
});

test("the meter estimates before any usage, and never invents a window", () => {
  const messages = conversation(10, 396);
  const estimated = contextMeter({
    messages,
    summary: "s".repeat(400),
    covers: 6,
    latestPromptTokens: null,
    windowTokens: null,
  });
  assert.equal(estimated.estimated, true);
  assert.equal(estimated.windowTokens, null);
  assert.equal(estimated.percent, null);
  // Summary (100) + the 4 uncovered messages only.
  const oneMessage = estimateTokens(messages[0]!.content);
  assert.equal(estimated.usedTokens, 100 + oneMessage * 4);
});

test("latestCompaction folds the newest valid event for the session", () => {
  const events = [
    { type: "compaction", data: { session: "a", summary: "first", covers: 10, tokensBefore: 900, tokensAfter: 200 } },
    { type: "compaction", data: { session: "b", summary: "other chat", covers: 5 } },
    { type: "compaction", data: { session: "a", summary: "  ", covers: 20 } },
    { type: "compaction", data: { session: "a", summary: "second", covers: 16 } },
    { type: "message", data: { session: "a", text: "hi" } },
  ];
  assert.deepEqual(latestCompaction(events, "a"), {
    summary: "second",
    covers: 16,
    tokensBefore: null,
    tokensAfter: null,
  });
  assert.equal(latestCompaction(events, "missing"), null);
});
