import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { joinIdentity, loadIdentity, newIdentity, saveIdentity } from "./identity.js";
import { resolvePaths } from "./paths.js";

async function tempHome(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "roan-identity-"));
  t.after(async () => {
    await rm(home, { recursive: true, force: true });
  });
  return home;
}

/**
 * The identity is the one file a device may not lose: a new node id is a new
 * device to every peer, and a new chain id is an empty history. These tests pin
 * the two properties that keep it that way: a write is atomic, and a file that
 * cannot be read is an error that names the file, never a silent fresh start.
 */
test("an identity round-trips through the file unchanged", async (t) => {
  const home = await tempHome(t);
  const paths = resolvePaths(home);
  await mkdir(paths.secrets, { recursive: true });

  const identity = newIdentity();
  await saveIdentity(paths, identity);
  const loaded = await loadIdentity(paths);
  assert.deepEqual(loaded, identity);
});

test("saving leaves no temporary file behind", async (t) => {
  const home = await tempHome(t);
  const paths = resolvePaths(home);
  await mkdir(paths.secrets, { recursive: true });

  await saveIdentity(paths, newIdentity());
  await saveIdentity(paths, newIdentity());
  const files = await readdir(paths.secrets);
  assert.deepEqual(files, ["identity.json"]);
});

test("the token is written owner-only", async (t) => {
  const home = await tempHome(t);
  const paths = resolvePaths(home);
  await mkdir(paths.secrets, { recursive: true });

  await saveIdentity(paths, newIdentity());
  const info = await stat(paths.identityFile);
  assert.equal(info.mode & 0o777, 0o600);
  assert.ok((await readFile(paths.identityFile, "utf8")).includes("token"));
});

test("a missing identity is null, so a first start can create one", async (t) => {
  const home = await tempHome(t);
  const paths = resolvePaths(home);
  assert.equal(await loadIdentity(paths), null);
});

test("a corrupt identity file is an error that names the file, not a silent new device", async (t) => {
  const home = await tempHome(t);
  const paths = resolvePaths(home);
  await mkdir(paths.secrets, { recursive: true });
  await writeFile(paths.identityFile, '{"nodeId":"node-abc","chainId"', "utf8");

  await assert.rejects(() => loadIdentity(paths), (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    assert.match(message, /identity\.json/);
    assert.match(message, /not valid JSON/);
    return true;
  });
});

test("a joining identity gets its own secret, never a shared token", () => {
  const identity = joinIdentity("chain-from-invite", "inv-1", "invite-secret");
  assert.equal(identity.chainId, "chain-from-invite");
  assert.equal(identity.inviteId, "inv-1");
  assert.notEqual(identity.token, "invite-secret");
  assert.ok(identity.token.length >= 32);
  assert.match(identity.nodeId, /^node-[0-9a-f]{8}$/);
  const other = joinIdentity("chain-from-invite", "inv-1", "invite-secret");
  assert.notEqual(identity.nodeId, other.nodeId);
  assert.notEqual(identity.token, other.token);
});
