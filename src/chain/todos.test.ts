import assert from "node:assert/strict";
import test from "node:test";

import { nextTodoId, todosFromEvents } from "./todos.js";
import { ChainTodoList } from "./todo-list.js";

const event = (data: unknown) => ({ type: "todo", data });

test("add, done, reopen, remove and clear fold newest-first per id", () => {
  const events = [
    event({ session: "a", op: "add", id: 1, text: "read the tests" }),
    event({ session: "a", op: "add", id: 2, text: "fix the bug" }),
    event({ session: "a", op: "done", id: 1 }),
    event({ session: "a", op: "reopen", id: 1 }),
    event({ session: "a", op: "remove", id: 2 }),
  ];
  assert.deepEqual(todosFromEvents(events, "a"), [{ id: 1, text: "read the tests", done: false, doing: false }]);
  assert.deepEqual(todosFromEvents([...events, event({ session: "a", op: "clear" })], "a"), []);
});

test("another conversation's list, and malformed events, are ignored", () => {
  const events = [
    event({ session: "a", op: "add", id: 1, text: "mine" }),
    event({ session: "b", op: "add", id: 1, text: "theirs" }),
    event({ session: "a", op: "done", id: 9 }),
    event({ session: "a", op: "add", id: 0, text: "bad id" }),
    event({ session: "a", op: "add", id: 2, text: "   " }),
    event({ session: "a", op: "nope", id: 3 }),
    event(true),
  ];
  assert.deepEqual(todosFromEvents(events, "a"), [{ id: 1, text: "mine", done: false, doing: false }]);
  assert.deepEqual(todosFromEvents(events, null), []);
});

test("a new list over the same chain survives a restart and keeps ids growing", () => {
  const chain: { type: string; data: unknown }[] = [];
  const options = {
    session: "chat",
    events: () => chain,
    append: (data: Record<string, unknown>) => chain.push({ type: "todo", data }),
  };
  const first = new ChainTodoList(options);
  const added = first.add("plan the release");
  assert.equal(added.id, 1);
  first.complete(1);

  // A second daemon run reads the same chain: the list is still there.
  const second = new ChainTodoList(options);
  assert.deepEqual(second.list(), [{ id: 1, text: "plan the release", done: true, doing: false }]);
  const next = second.add("ship it");
  assert.equal(next.id, 2, "ids keep growing from the chain, not from memory");
  second.remove(1);
  assert.deepEqual(second.list(), [{ id: 2, text: "ship it", done: false, doing: false }]);
  assert.equal(nextTodoId(chain, "chat"), 3);
  assert.throws(() => second.complete(99), /unknown todo id/);
});

test("doing marks the current task; done and reopen clear it", () => {
  const events = [
    { type: "todo", data: { session: "a", op: "add", id: 1, text: "one" } },
    { type: "todo", data: { session: "a", op: "add", id: 2, text: "two" } },
    { type: "todo", data: { session: "a", op: "doing", id: 1 } },
  ];
  assert.deepEqual(todosFromEvents(events, "a"), [
    { id: 1, text: "one", done: false, doing: true },
    { id: 2, text: "two", done: false, doing: false },
  ]);
  const finished = [...events, { type: "todo", data: { session: "a", op: "done", id: 1 } }];
  assert.deepEqual(todosFromEvents(finished, "a")[0], { id: 1, text: "one", done: true, doing: false });
  const reopened = [...finished, { type: "todo", data: { session: "a", op: "reopen", id: 1 } }];
  assert.deepEqual(todosFromEvents(reopened, "a")[0], { id: 1, text: "one", done: false, doing: false });
});
