import assert from "node:assert/strict";
import test from "node:test";

import { conversationModel, modelForSession } from "./session-model.js";

const event = (type: string, data: unknown) => ({ type, data });

test("the newest model picked for a conversation wins", () => {
  const events = [
    event("session_model", { session: "a", model: "first" }),
    event("session_model", { session: "b", model: "other" }),
    event("session_model", { session: "a", model: "second" }),
  ];
  assert.equal(conversationModel(events, "a"), "second");
  assert.equal(conversationModel(events, "b"), "other");
  assert.equal(conversationModel(events, "c"), null);
  assert.equal(conversationModel(events, null), null);
});

test("a malformed choice is skipped, not treated as a reset", () => {
  const events = [
    event("session_model", { session: "a", model: "kept" }),
    event("session_model", { session: "a", model: "  " }),
    event("session_model", { session: "a" }),
    event("plan_mode", { session: "a", enabled: true }),
  ];
  assert.equal(conversationModel(events, "a"), "kept");
});

test("a turn model falls back to the chain default", () => {
  const events = [event("session_model", { session: "a", model: "cheap" })];
  assert.equal(modelForSession(events, "a", "default"), "cheap");
  assert.equal(modelForSession(events, "b", "default"), "default");
  assert.equal(modelForSession([], "a", "default"), "default");
});
