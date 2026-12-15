import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import { withTempDir } from "../testing/temp-dir.js";
import {
  githubTokenStatus,
  loadGithubToken,
  removeGithubToken,
  saveGithubToken,
} from "./github-token-config.js";

describe("github token config", () => {
  it("status is boolean-only and never carries the token", async () => {
    await withTempDir(async (home) => {
      assert.deepEqual(await githubTokenStatus(home), { signedIn: false, problem: null });
      await saveGithubToken(home, "  ghp_example  ");
      const status = await githubTokenStatus(home);
      assert.deepEqual(status, { signedIn: true, problem: null });
      assert.ok(!JSON.stringify(status).includes("ghp_example"));
      assert.equal(await loadGithubToken(home), "ghp_example");
    });
  });

  it("an empty token is refused and nothing is written", async () => {
    await withTempDir(async (home) => {
      await assert.rejects(saveGithubToken(home, "   "), /the token is empty/);
      assert.deepEqual(await githubTokenStatus(home), { signedIn: false, problem: null });
    });
  });

  it("saving keeps other keys; removing keeps them too and signs out", async () => {
    await withTempDir(async (home) => {
      await writeFile(join(home, "github.json"), JSON.stringify({ other: 1 }), "utf8");
      await saveGithubToken(home, "tok");
      await removeGithubToken(home);
      assert.equal(await loadGithubToken(home), null);
      assert.deepEqual(JSON.parse(await readFile(join(home, "github.json"), "utf8")), {
        other: 1,
        token: null,
      });
    });
  });

  it("a malformed file surfaces as a problem; save refuses, remove is the way out", async () => {
    await withTempDir(async (home) => {
      const raw = "{broken";
      await writeFile(join(home, "github.json"), raw, "utf8");
      assert.deepEqual(await githubTokenStatus(home), {
        signedIn: false,
        problem: "github.json is not valid JSON",
      });
      assert.equal(await loadGithubToken(home), null);
      await assert.rejects(saveGithubToken(home, "tok"), /not valid JSON/);
      assert.equal(await readFile(join(home, "github.json"), "utf8"), raw);
      // Removal is the owner's explicit way out of a malformed file: it
      // replaces it with the tombstone instead of refusing like a save.
      await removeGithubToken(home);
      assert.deepEqual(JSON.parse(await readFile(join(home, "github.json"), "utf8")), {
        token: null,
      });
    });
  });

  it("a non-string token in the file counts as signed out", async () => {
    await withTempDir(async (home) => {
      await writeFile(join(home, "github.json"), JSON.stringify({ token: 42 }), "utf8");
      assert.equal((await githubTokenStatus(home)).signedIn, false);
      assert.equal(await loadGithubToken(home), null);
    });
  });
});
