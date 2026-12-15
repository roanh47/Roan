/**
 * Chaos at the chain boundary: malformed events, hostile fields, failing
 * listeners and a full disk. The store is the record; nothing here may
 * crash the daemon, wedge sync, or lose what was already durable.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { normalizeImages } from "./attachments.js";
import { writeFileAtomicSync } from "./atomic-file.js";
import { EventStore, MAX_EVENT_DATA_CHARS, StoreError } from "./store.js";
import { validateEvent } from "../protocol/validate.js";
import { parseFrame } from "../transport/parse.js";

test("unknown event types are preserved; non-tokens and missing senders are refused", () => {
  const store = EventStore.open(":memory:");
  const kept = store.append("c", {
    id: "1",
    node: "newer-device",
    type: "hologram" as never,
    data: { depth: 3 },
  });
  assert.equal(kept.type as string, "hologram");
  assert.equal(store.readTypes("c", ["hologram" as never]).length, 1);
  for (const bad of ["", "has space", "semi;colon", "x".repeat(65), "9lives"]) {
    assert.throws(
      () => store.append("c", { id: `bad-${bad}`, node: "n", type: bad as never, data: null }),
      StoreError,
      bad,
    );
  }
  assert.throws(
    () => store.append("c", { id: "2", node: "", type: "message", data: null }),
    StoreError,
  );
  assert.equal(store.head("c"), 1, "only the preserved event landed");
  store.close();
});

test("huge fields, absurd timestamps and oversized data are refused by name", () => {
  const store = EventStore.open(":memory:");
  assert.throws(
    () => store.append("c", { id: "x".repeat(513), node: "n", type: "message", data: null }),
    /event\.id is 513 characters/,
  );
  assert.throws(
    () => store.append("c", { id: "1", node: "n".repeat(513), type: "message", data: null }),
    /event\.node is 513 characters/,
  );
  for (const ts of [-1, 1.5, Number.MAX_SAFE_INTEGER, Number.NaN]) {
    assert.throws(
      () => store.append("c", { id: `ts-${String(ts)}`, node: "n", ts, type: "message", data: null }),
      StoreError,
      String(ts),
    );
  }
  // Clock skew inside the range is stored as sent; folds decide what it means.
  const skewed = store.append("c", {
    id: "skew",
    node: "n",
    ts: Date.now() + 365 * 86_400_000,
    type: "message",
    data: null,
  });
  assert.ok(skewed.ts > Date.now());
  assert.throws(
    () =>
      store.append("c", {
        id: "huge",
        node: "n",
        type: "message",
        data: { blob: "x".repeat(MAX_EVENT_DATA_CHARS) },
      }),
    /always fits one peer frame/,
  );
  assert.equal(store.head("c"), 1);
  store.close();
});

test("circular and BigInt data are StoreErrors, not raw TypeErrors", () => {
  const store = EventStore.open(":memory:");
  const circular: Record<string, unknown> = {};
  circular["self"] = circular;
  assert.throws(
    () => store.append("c", { id: "1", node: "n", type: "message", data: circular }),
    StoreError,
  );
  assert.throws(
    () => store.append("c", { id: "2", node: "n", type: "message", data: { n: 10n } }),
    StoreError,
  );
  assert.equal(store.head("c"), 0);
  store.close();
});

test("a throwing append listener neither fails the append nor starves the rest", () => {
  const store = EventStore.open(":memory:");
  const seen: string[] = [];
  store.onAppend(() => {
    throw new Error("listener boom");
  });
  store.onAppend((event) => seen.push(event.id));
  const stored = store.append("c", { id: "1", node: "n", type: "message", data: null });
  assert.equal(stored.seq, 1);
  assert.deepEqual(seen, ["1"], "the listener behind the throwing one still ran");
  store.close();
});

test("a batch with a bad event late in it writes nothing", () => {
  const store = EventStore.open(":memory:");
  assert.throws(() =>
    store.appendBatch("c", [
      { id: "1", node: "n", type: "message", data: null },
      { id: "2", node: "", type: "message", data: null },
    ]),
  );
  assert.equal(store.head("c"), 0);
  store.close();
});

test("protocol validation preserves unknown types and refuses deep nesting", () => {
  const event = validateEvent({
    v: 1,
    chain: "c",
    seq: 1,
    id: "1",
    node: "n",
    ts: 1,
    type: "future_thing",
    data: { ok: true },
  });
  assert.equal(event.type as string, "future_thing");
  let deep: Record<string, unknown> = {};
  let cursor = deep;
  for (let i = 0; i < 200; i += 1) {
    const next: Record<string, unknown> = {};
    cursor["next"] = next;
    cursor = next;
  }
  assert.throws(
    () =>
      validateEvent({
        v: 1,
        chain: "c",
        seq: 1,
        id: "1",
        node: "n",
        ts: 1,
        type: "message",
        data: deep,
      }),
    /must be a JSON value/,
  );
});

test("frame parsing refuses malformed events without throwing", () => {
  const bad = [
    "not json",
    "null",
    "[]",
    '{"t":"append"}',
    '{"t":"append","event":null}',
    '{"t":"append","event":{"v":1,"chain":"c","seq":1,"id":"1","ts":1,"type":"message","data":null}}',
    '{"t":"append","event":{"v":1,"chain":"c","seq":1,"id":"1","node":"n","ts":1,"type":"bad type!","data":null}}',
    '{"t":"append","event":{"v":1,"chain":"c","seq":-1,"id":"1","node":"n","ts":1,"type":"message","data":null}}',
    '{"t":"events","events":"nope"}',
    '{"t":"tool_req","call":"1","node":"n","tool":"read_file","args":[1,2]}',
    '{"t":"mystery"}',
  ];
  for (const raw of bad) {
    const parsed = parseFrame(raw);
    assert.equal(parsed.ok, false, raw);
  }
  const good = parseFrame(
    '{"t":"append","event":{"v":1,"chain":"c","seq":1,"id":"1","node":"n","ts":1,"type":"future_thing","data":{"x":1}}}',
  );
  assert.equal(good.ok, true, "an unknown type token is a good frame");
});

test("image attachments refuse smuggled mime types and non-base64 data", () => {
  assert.deepEqual(normalizeImages({ mime: "image/png;base64,evil", data: "AAAA" }, undefined), []);
  assert.deepEqual(normalizeImages({ mime: "text/html", data: "AAAA" }, undefined), []);
  assert.deepEqual(normalizeImages({ mime: "image/png", data: "not base64!!" }, undefined), []);
  assert.equal(normalizeImages({ mime: "image/png", data: "AAAA" }, undefined).length, 1);
});

test("an atomic write that hits a size limit leaves the old file intact", (t) => {
  if (process.platform === "win32") {
    t.skip("ulimit is a POSIX shell feature");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "roan-chaos-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, "config.json");
  writeFileSync(target, "the old, intact contents\n");
  // A child under a 1-block file-size limit: the write fails part-way,
  // the way a full disk fails it. The target must survive untouched.
  const script = join(dir, "write.mjs");
  const atomic = new URL("./atomic-file.js", import.meta.url).pathname;
  writeFileSync(
    script,
    `import { writeFileAtomicSync } from ${JSON.stringify(atomic)};\n` +
      `try { writeFileAtomicSync(${JSON.stringify(target)}, "x".repeat(200_000)); console.log("wrote"); }\n` +
      `catch (error) { console.log("failed:" + error.code); }\n`,
  );
  const out = execFileSync("bash", ["-c", `ulimit -f 1; exec node ${JSON.stringify(script)}`], {
    encoding: "utf8",
  });
  assert.match(out, /failed:/, out);
  assert.equal(readFileSync(target, "utf8"), "the old, intact contents\n");
});

test("writeFileAtomicSync round-trips a large payload whole", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "roan-chaos-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, "big.txt");
  const payload = "y".repeat(500_000);
  writeFileAtomicSync(target, payload);
  assert.equal(readFileSync(target, "utf8"), payload);
});

test("a disk that fills mid-batch keeps the chain whole and readable", (t) => {
  if (process.platform === "win32") {
    t.skip("ulimit is a POSIX shell feature");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "roan-chaos-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "chain.db");
  const script = join(dir, "fill.mjs");
  const storeModule = new URL("./store.js", import.meta.url).pathname;
  // Batches of ten 20k events under a small file-size limit: a batch that
  // hits the limit must roll back whole, never land half of itself.
  writeFileSync(
    script,
    `import { EventStore } from ${JSON.stringify(storeModule)};\n` +
      `const store = EventStore.open(${JSON.stringify(dbPath)});\n` +
      `let batches = 0;\n` +
      `try {\n` +
      `  for (let b = 0; b < 200; b++) {\n` +
      `    const events = Array.from({length: 10}, (_, i) => ({id: "b"+b+"-"+i, node: "n", type: "message", data: {blob: "x".repeat(20000)}}));\n` +
      `    store.appendBatch("c", events);\n` +
      `    batches++;\n` +
      `  }\n` +
      `  console.log("filled:" + batches);\n` +
      `} catch (error) {\n` +
      `  console.log("failed:" + batches + ":" + error.message.slice(0, 80));\n` +
      `}\n` +
      `try { store.close(); } catch {}\n`,
  );
  const out = execFileSync("bash", ["-c", `ulimit -f 512; exec node ${JSON.stringify(script)}`], {
    encoding: "utf8",
  });
  assert.match(out, /failed:/, out);
  const store = EventStore.open(dbPath);
  try {
    assert.deepEqual(store.integrity(), [], "the database file is not corrupt");
    const head = store.head("c");
    assert.ok(head > 0, "earlier batches survived");
    assert.equal(head % 10, 0, `head ${String(head)} is a whole number of batches`);
    assert.equal(store.read("c", 1, head).length, head, "everything durable reads back");
  } finally {
    store.close();
  }
});

test("unknown envelope fields are preserved, and old database files gain the column", () => {
  const store = EventStore.open(":memory:");
  const kept = store.append("c", {
    id: "future-1",
    node: "newer-device",
    type: "message",
    data: { text: "hi" },
    origin: "future-build",
    sig: "deadbeef",
  });
  assert.equal(kept["origin"], "future-build", "the append result carries the field");
  const read = store.read("c", 1, 1)[0];
  assert.equal(read?.["origin"], "future-build", "and so does a later read");
  assert.equal(read?.["sig"], "deadbeef");
  store.close();

  // A database file written before `extra` existed: no column, one row.
  // Opening it must migrate in place, keep the row, and accept new fields.
  const dir = mkdtempSync(join(tmpdir(), "roan-store-old-"));
  const dbPath = join(dir, "chain.db");
  try {
    const old = new DatabaseSync(dbPath);
    old.exec(
      "CREATE TABLE events (chain TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, " +
        "node TEXT NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, " +
        "PRIMARY KEY (chain, seq), UNIQUE (chain, id)) STRICT",
    );
    old
      .prepare("INSERT INTO events VALUES ('c', 1, 'old-1', 'n', 1, 'message', '{\"text\":\"old\"}')")
      .run();
    old.close();

    const migrated = EventStore.open(dbPath);
    try {
      assert.equal(migrated.head("c"), 1, "the old row survived the migration");
      assert.equal(migrated.read("c", 1, 1)[0]?.id, "old-1");
      const added = migrated.append("c", {
        id: "new-1",
        node: "n",
        type: "message",
        data: null,
        origin: "future-build",
      });
      assert.equal(added.seq, 2);
      assert.equal(migrated.read("c", 2, 1)[0]?.["origin"], "future-build");
      assert.deepEqual(migrated.integrity(), []);
    } finally {
      migrated.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
