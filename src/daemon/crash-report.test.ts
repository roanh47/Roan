import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  CRASH_KEEP,
  crashDir,
  crashDoctorLine,
  latestCrash,
  writeCrashReport,
} from "./crash-report.js";

test("S37 a crash leaves a redacted, owner-only report on this device", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "roan-crash-"));
  const secret = "sk-ant-abcdefghijklmnopqrstuvwxyz0123456789";
  const file = writeCrashReport(
    workspace,
    "uncaught-exception",
    new Error(`boom while using ${secret}`),
    new Date("2026-12-15T12:00:00Z"),
  );
  assert.ok(file !== null);
  const text = await readFile(file, "utf8");
  assert.doesNotMatch(text, /sk-ant-/, "the key never lands in the report");
  assert.match(text, /\[redacted\]/);
  const info = await stat(file);
  assert.equal(info.mode & 0o777, 0o600);
  const latest = latestCrash(workspace);
  assert.equal(latest?.kind, "uncaught-exception");
  assert.equal(latest?.at, "2026-12-15T12:00:00.000Z");
  assert.match(crashDoctorLine(workspace), /last uncaught exception/);
  assert.match(crashDoctorLine(workspace), /stays on this device/);
});

test("S37 no crash is the honest none; only the newest reports are kept", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "roan-crash-"));
  assert.equal(latestCrash(workspace), null);
  assert.equal(crashDoctorLine(workspace), "crash: none recorded on this device");
  for (let i = 0; i < CRASH_KEEP + 3; i++) {
    writeCrashReport(
      workspace,
      "unhandled-rejection",
      new Error(`stray ${String(i)}`),
      new Date(Date.UTC(2026, 11, 15, 12, 0, i)),
    );
  }
  const files = await readdir(crashDir(workspace));
  assert.equal(files.filter((name) => name.endsWith(".json")).length, CRASH_KEEP);
  assert.match(latestCrash(workspace)?.message ?? "", /stray 12/);
});

test("S37 a non-Error rejection and an unwritable home never throw", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "roan-crash-"));
  const file = writeCrashReport(workspace, "unhandled-rejection", "plain string reason");
  assert.ok(file !== null);
  assert.match(latestCrash(workspace)?.message ?? "", /plain string reason/);
  // A workspace under a plain file: the handler reports null, not a throw.
  const blocker = join(workspace, "blocker");
  await writeFile(blocker, "not a folder");
  assert.equal(writeCrashReport(join(blocker, "ws"), "uncaught-exception", new Error("x")), null);
});
