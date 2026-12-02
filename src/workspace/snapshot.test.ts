import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { BLOB_CHUNK_BYTES, blobChunks, hashBuffer } from "./blob.js";
import { blobsAt, restoreWorkspaceAt, workspaceAt } from "./snapshot.js";

const put = (seq: number, path: string, content: string) => ({ seq, type: "workspace", data: { op: "put", path, content } });
const del = (seq: number, path: string) => ({ seq, type: "workspace", data: { op: "delete", path } });

test("the workspace at a sequence ignores later puts and deletes", () => {
  const events = [
    put(1, "a.txt", "one"),
    put(2, "b.txt", "two"),
    del(3, "a.txt"),
    put(4, "a.txt", "four"),
    put(5, "c.txt", "five"),
  ];
  const at3 = workspaceAt(events, 3);
  assert.deepEqual([...at3.keys()].sort(), ["b.txt"]);
  assert.equal(at3.get("b.txt")?.content, "two");

  const at4 = workspaceAt(events, 4);
  assert.equal(at4.get("a.txt")?.content, "four");
  assert.deepEqual([...at4.keys()].sort(), ["a.txt", "b.txt"]);
});

test("a binary put resolves from the blob chunks before the checkpoint", async () => {
  const bytes = Buffer.from("binary-ish payload");
  const hash = hashBuffer(bytes);
  const chunks = blobChunks(bytes).map((part, index) => ({
    seq: index + 1,
    type: "blob",
    data: { hash, path: "big.bin", ...part },
  }));
  const events = [...chunks, { seq: chunks.length + 1, type: "workspace", data: { op: "put", path: "big.bin", blobHash: hash } }];

  const root = await mkdtemp(join(tmpdir(), "roan-snapshot-"));
  try {
    await writeFile(join(root, "left-over.txt"), "newer");
    await mkdir(join(root, "notes"));
    await writeFile(join(root, "notes", "after.txt"), "also newer");
    const outcome = await restoreWorkspaceAt(root, events, chunks.length + 1);
    assert.equal(outcome.written, 1);
    assert.equal(outcome.removed, 2, "files that did not exist at that point are gone");
    assert.deepEqual(await readFile(join(root, "big.bin")), bytes);
    assert.deepEqual(await readdir(root), ["big.bin"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a missing blob chunk skips the file instead of writing half of it", async () => {
  const bytes = Buffer.alloc(BLOB_CHUNK_BYTES + 10, 7);
  const hash = hashBuffer(bytes);
  const chunks = blobChunks(bytes);
  const events = [
    { seq: 1, type: "blob", data: { hash, path: "x.bin", ...chunks[0] } },
    { seq: 2, type: "workspace", data: { op: "put", path: "x.bin", blobHash: hash } },
  ];
  const root = await mkdtemp(join(tmpdir(), "roan-snapshot-"));
  try {
    const outcome = await restoreWorkspaceAt(root, events, 2);
    assert.equal(outcome.written, 0);
    assert.deepEqual(outcome.skipped, ["x.bin"]);
    assert.deepEqual(await readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("text puts are restored and the blob slate only sees chunks in range", async () => {
  const bytes = Buffer.from("later binary");
  const hash = hashBuffer(bytes);
  const events = [
    put(1, "keep.txt", "kept"),
    { seq: 2, type: "blob", data: { hash, path: "late.bin", ...blobChunks(bytes)[0] } },
    { seq: 3, type: "workspace", data: { op: "put", path: "late.bin", blobHash: hash } },
  ];
  const root = await mkdtemp(join(tmpdir(), "roan-snapshot-"));
  try {
    const outcome = await restoreWorkspaceAt(root, events, 1);
    assert.equal(outcome.written, 1);
    assert.equal(await readFile(join(root, "keep.txt"), "utf8"), "kept");
    assert.equal(blobsAt(events, 1).get(hash), null, "chunks after the checkpoint are not part of it");
    assert.notEqual(blobsAt(events, 3).get(hash), null, "the same events up to the put do resolve it");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
