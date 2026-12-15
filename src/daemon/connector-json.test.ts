import assert from "node:assert/strict";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import { withTempDir } from "../testing/temp-dir.js";
import { patchJson, readJson, secretOf, textOf, writeJson } from "./connector-json.js";

describe("connector json", () => {
  it("a missing file reads as empty with no problem", async () => {
    await withTempDir(async (home) => {
      assert.deepEqual(await readJson(home, "github.json"), { value: {}, problem: null });
      // A missing home directory is the same first-run state, not an error.
      assert.deepEqual(await readJson(join(home, "nope"), "github.json"), {
        value: {},
        problem: null,
      });
    });
  });

  it("malformed and non-object files report a problem without echoing content", async () => {
    await withTempDir(async (home) => {
      await writeFile(join(home, "a.json"), "{secret-token-here", "utf8");
      const bad = await readJson(home, "a.json");
      assert.deepEqual(bad.value, {});
      assert.equal(bad.problem, "a.json is not valid JSON");
      assert.ok(!String(bad.problem).includes("secret-token-here"));

      for (const raw of ["[1,2]", '"text"', "42", "null", "true"]) {
        await writeFile(join(home, "a.json"), raw, "utf8");
        const result = await readJson(home, "a.json");
        assert.deepEqual(result.value, {}, raw);
        assert.equal(result.problem, "a.json is not a JSON object", raw);
      }
    });
  });

  it("patch merges into the existing object and keeps unknown keys", async () => {
    await withTempDir(async (home) => {
      await writeJson(home, "a.json", { keep: 1, token: "old" });
      await patchJson(home, "a.json", (value) => {
        value["token"] = "new";
      });
      assert.deepEqual((await readJson(home, "a.json")).value, { keep: 1, token: "new" });
    });
  });

  it("patch refuses to overwrite a malformed file and leaves it byte-identical", async () => {
    await withTempDir(async (home) => {
      const raw = "{not json, but the owner's only copy";
      await writeFile(join(home, "a.json"), raw, "utf8");
      await assert.rejects(
        patchJson(home, "a.json", (value) => {
          value["token"] = "new";
        }),
        /a\.json is not valid JSON; remove the file or fix it before saving here/,
      );
      assert.equal(await readFile(join(home, "a.json"), "utf8"), raw);
    });
  });

  it("a patch that throws writes nothing", async () => {
    await withTempDir(async (home) => {
      await writeJson(home, "a.json", { keep: 1 });
      await assert.rejects(
        patchJson(home, "a.json", () => {
          throw new Error("bad field");
        }),
        /bad field/,
      );
      assert.deepEqual((await readJson(home, "a.json")).value, { keep: 1 });
    });
  });

  it("writes are owner-only, tightening a pre-existing loose file", async () => {
    await withTempDir(async (home) => {
      const target = join(home, "a.json");
      await writeFile(target, "{}\n", { encoding: "utf8", mode: 0o644 });
      await chmod(target, 0o644);
      await writeJson(home, "a.json", { token: "x" });
      assert.equal((await stat(target)).mode & 0o777, 0o600);
      assert.ok((await readFile(target, "utf8")).endsWith("\n"));
    });
  });

  it("write creates a missing home directory", async () => {
    await withTempDir(async (home) => {
      const nested = join(home, "deep", "home");
      await writeJson(nested, "a.json", { ok: true });
      assert.deepEqual((await readJson(nested, "a.json")).value, { ok: true });
    });
  });

  it("secretOf trims and treats blank or non-string as unset; textOf trims", () => {
    assert.equal(secretOf("  abc  "), "abc");
    assert.equal(secretOf("   "), null);
    assert.equal(secretOf(""), null);
    assert.equal(secretOf(null), null);
    assert.equal(secretOf(42), null);
    assert.equal(secretOf({ token: "x" }), null);
    assert.equal(textOf("  https://x  "), "https://x");
    assert.equal(textOf(undefined), "");
    assert.equal(textOf(42), "");
  });
});
