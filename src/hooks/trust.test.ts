import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hooksStatus, loadTrustedHooks, trustHooks, untrustHooks } from "./trust.js";

async function homeWithHooks(content: string): Promise<{ home: string; state: string }> {
  const home = await mkdtemp(join(tmpdir(), "roan-hooks-"));
  const state = join(home, "state");
  await writeFile(join(home, "hooks.json"), content, "utf8");
  return { home, state };
}

test("synced hooks do not run until this device trusts the exact content", async () => {
  const { home, state } = await homeWithHooks(JSON.stringify({ turn_start: ["echo hi"] }));
  assert.equal((await hooksStatus(home, state)).trusted, false);
  assert.equal(await loadTrustedHooks(home, state), null);

  const trusted = await trustHooks(home, state);
  assert.equal(trusted.trusted, true);
  assert.deepEqual(await loadTrustedHooks(home, state), { turn_start: ["echo hi"] });
});

test("editing hooks.json after approval drops trust again", async () => {
  const { home, state } = await homeWithHooks(JSON.stringify({ turn_start: ["echo hi"] }));
  await trustHooks(home, state);
  await writeFile(join(home, "hooks.json"), JSON.stringify({ turn_start: ["echo changed"] }), "utf8");
  assert.equal((await hooksStatus(home, state)).trusted, false);
  assert.equal(await loadTrustedHooks(home, state), null);
});

test("untrust stops hooks on this device; absent file is a clean no", async () => {
  const { home, state } = await homeWithHooks(JSON.stringify({ tool_before: ["true"] }));
  await trustHooks(home, state);
  await untrustHooks(state);
  assert.equal(await loadTrustedHooks(home, state), null);

  const empty = await mkdtemp(join(tmpdir(), "roan-hooks-empty-"));
  const status = await hooksStatus(empty, join(empty, "state"));
  assert.deepEqual(status, { present: false, trusted: false, hash: null, hooks: {} });
  await assert.rejects(trustHooks(empty, join(empty, "state")), /no hooks\.json/);
});

test("only string commands survive parsing", async () => {
  const { home, state } = await homeWithHooks(
    JSON.stringify({ turn_start: ["echo ok", 42, null], bogus: "nope" }),
  );
  await trustHooks(home, state);
  assert.deepEqual(await loadTrustedHooks(home, state), { turn_start: ["echo ok"] });
});
