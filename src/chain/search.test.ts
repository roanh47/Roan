import assert from "node:assert/strict";
import { test } from "node:test";

import { searchEvents, searchStore } from "./search.js";
import { EventStore } from "./store.js";

function seeded(): EventStore {
  const store = EventStore.open(":memory:");
  store.appendBatch("c", [
    { id: "1", node: "n", type: "message", data: { text: "the Disk filled up" } },
    { id: "2", node: "n", type: "tool_result", data: { disk: "key only, no value match" } },
    { id: "3", node: "n", type: "message", data: { text: 'a "quoted" needle and a \\ slash' } },
    { id: "4", node: "n", type: "message", data: { text: "café Über needle" } },
    { id: "5", node: "n", type: "assistant", data: { text: "disk again" } },
  ]);
  return store;
}

test("searchStore prefilter still verifies: keys are not searched", () => {
  const store = seeded();
  try {
    const hits = searchStore(store, "c", "disk");
    assert.deepEqual(hits.hits.map((hit) => hit.seq), [1, 5]);
    assert.equal(hits.truncated, false);
    assert.deepEqual(searchStore(store, "c", "absent").hits, []);
  } finally {
    store.close();
  }
});

test("searchStore falls back for needles JSON encoding would hide", () => {
  const store = seeded();
  try {
    assert.deepEqual(
      searchStore(store, "c", '"quoted"').hits.map((hit) => hit.seq),
      [3],
    );
    assert.deepEqual(
      searchStore(store, "c", "\\ slash").hits.map((hit) => hit.seq),
      [3],
    );
    assert.deepEqual(
      searchStore(store, "c", "CAFÉ").hits.map((hit) => hit.seq),
      [4],
    );
  } finally {
    store.close();
  }
});

test("searchStore honours the limit and reports truncation", () => {
  const store = seeded();
  try {
    const hits = searchStore(store, "c", "disk", { limit: 1 });
    assert.equal(hits.hits.length, 1);
    assert.equal(hits.truncated, true);
  } finally {
    store.close();
  }
});

test("searchStore sees events appended after an earlier search", () => {
  const store = seeded();
  try {
    assert.deepEqual(searchStore(store, "c", "freshneedle").hits, []);
    store.append("c", {
      id: "6", node: "n", type: "message", data: { text: "freshneedle here" },
    });
    assert.deepEqual(
      searchStore(store, "c", "freshneedle").hits.map((hit) => hit.seq),
      [6],
    );
  } finally {
    store.close();
  }
});

test("searchEvents stops at the first matching string in traversal order", () => {
  const result = searchEvents(
    [{ seq: 1, type: "message", data: { a: ["no", { b: "yes needle" }], c: "needle later" } }],
    "needle",
  );
  assert.equal(result.hits[0]?.snippet, "yes needle");
});
