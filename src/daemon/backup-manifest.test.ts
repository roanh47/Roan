import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import { withTempDir } from "../testing/temp-dir.js";
import { fileEntry, parseManifest, sha256Hex } from "./backup-manifest.js";

const SHA = "a".repeat(64);

function manifest(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    kind: "roan-backup",
    createdAt: "2026-12-15T00:00:00.000Z",
    chainId: "chain-1",
    count: 3,
    head: 3,
    sessions: 1,
    files: [{ name: "chain.jsonl", bytes: 10, sha256: SHA }],
    ...overrides,
  });
}

describe("backup manifest", () => {
  it("parses a well-formed manifest", () => {
    const parsed = parseManifest(manifest(), "manifest.json");
    assert.equal(parsed.chainId, "chain-1");
    assert.equal(parsed.count, 3);
    assert.deepEqual(parsed.files, [{ name: "chain.jsonl", bytes: 10, sha256: SHA }]);
  });

  it("rejects invalid JSON and non-objects, naming where", () => {
    assert.throws(() => parseManifest("{nope", "m.json"), /backup manifest m\.json is not valid JSON/);
    assert.throws(() => parseManifest("[1]", "m.json"), /backup manifest m\.json is not an object/);
    assert.throws(() => parseManifest("null", "m.json"), /is not an object/);
  });

  it("rejects the wrong version or kind", () => {
    assert.throws(() => parseManifest(manifest({ version: 2 }), "m"), /not a version 1 roan-backup/);
    assert.throws(() => parseManifest(manifest({ kind: "other" }), "m"), /not a version 1/);
    assert.throws(() => parseManifest(manifest({ version: "1" }), "m"), /not a version 1/);
  });

  it("rejects empty text fields and bad counts, naming the field", () => {
    assert.throws(() => parseManifest(manifest({ chainId: "" }), "m"), /chainId must be a non-empty string/);
    assert.throws(() => parseManifest(manifest({ createdAt: 7 }), "m"), /createdAt must be/);
    for (const bad of [-1, 1.5, "3", Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(
        () => parseManifest(manifest({ count: bad }), "m"),
        /count must be a non-negative integer/,
        String(bad),
      );
    }
    assert.throws(() => parseManifest(manifest({ head: -1 }), "m"), /head must be/);
    assert.throws(() => parseManifest(manifest({ sessions: null }), "m"), /sessions must be/);
  });

  it("rejects an empty or missing file list", () => {
    assert.throws(() => parseManifest(manifest({ files: [] }), "m"), /files must be a non-empty list/);
    assert.throws(() => parseManifest(manifest({ files: {} }), "m"), /files must be a non-empty list/);
  });

  it("a manifest may only name plain files beside itself, never a path out", () => {
    for (const name of ["../chain.jsonl", "sub/chain.jsonl", "sub\\chain.jsonl", "/etc/passwd", "", ".", ".."]) {
      assert.throws(
        () => parseManifest(manifest({ files: [{ name, bytes: 1, sha256: SHA }] }), "m"),
        /files\[0\]\.name must be a plain file name/,
        name,
      );
    }
  });

  it("rejects bad byte counts and hashes per entry", () => {
    assert.throws(
      () => parseManifest(manifest({ files: [{ name: "a", bytes: -1, sha256: SHA }] }), "m"),
      /files\[0\]\.bytes must be a non-negative integer/,
    );
    for (const sha256 of ["abc", "A".repeat(64), "g".repeat(64), 42]) {
      assert.throws(
        () => parseManifest(manifest({ files: [{ name: "a", bytes: 1, sha256 }] }), "m"),
        /files\[0\]\.sha256 must be 64 hex characters/,
        String(sha256),
      );
    }
    assert.throws(
      () => parseManifest(manifest({ files: ["chain.jsonl"] }), "m"),
      /files\[0\] is not an object/,
    );
  });

  it("sha256Hex and fileEntry agree with the bytes on disk", async () => {
    // Known vector: sha256("abc").
    assert.equal(
      sha256Hex("abc"),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    await withTempDir(async (dir) => {
      const path = join(dir, "chain.jsonl");
      await writeFile(path, "abc", "utf8");
      assert.deepEqual(fileEntry(path, "chain.jsonl"), {
        name: "chain.jsonl",
        bytes: 3,
        sha256: sha256Hex(Buffer.from("abc")),
      });
      assert.throws(() => fileEntry(join(dir, "missing"), "missing"));
    });
  });
});
