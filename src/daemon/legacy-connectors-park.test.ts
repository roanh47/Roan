import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import { withTempDir } from "../testing/temp-dir.js";
import { hasLegacyConnectors, legacyDir, parkLegacyConnectors } from "./legacy-connectors-park.js";

const NOW = new Date("2026-12-15T10:20:30.400Z");
const STAMP = "2026-12-15T10-20-30-400Z";

async function seedLegacy(home: string): Promise<void> {
  await mkdir(legacyDir(home), { recursive: true });
  await writeFile(join(legacyDir(home), "github.json"), '{"token":"old"}', "utf8");
}

describe("parking legacy connectors", () => {
  it("nothing to park: missing or empty legacy dir is a quiet null", async () => {
    await withTempDir(async (home) => {
      assert.equal(await hasLegacyConnectors(home), false);
      assert.equal(await parkLegacyConnectors(home, NOW), null);
      await mkdir(legacyDir(home), { recursive: true });
      assert.equal(await hasLegacyConnectors(home), false);
      assert.equal(await parkLegacyConnectors(home, NOW), null);
    });
  });

  it("moves the whole legacy dir aside, content intact, original gone", async () => {
    await withTempDir(async (home) => {
      await seedLegacy(home);
      assert.equal(await hasLegacyConnectors(home), true);
      const parked = await parkLegacyConnectors(home, NOW);
      assert.equal(parked, join(home, "workspace", "parked", `${STAMP}-legacy-connectors`));
      assert.equal(
        await readFile(join(parked ?? "", "connectors", "github.json"), "utf8"),
        '{"token":"old"}',
      );
      assert.equal(await hasLegacyConnectors(home), false);
      // A second park (next join) finds nothing and does not error.
      assert.equal(await parkLegacyConnectors(home, NOW), null);
    });
  });

  it("a same-stamp collision parks under a suffixed name instead of merging", async () => {
    await withTempDir(async (home) => {
      const first = join(home, "workspace", "parked", `${STAMP}-legacy-connectors`);
      await mkdir(first, { recursive: true });
      await writeFile(join(first, "earlier.txt"), "keep me", "utf8");
      await seedLegacy(home);
      const parked = await parkLegacyConnectors(home, NOW);
      assert.equal(parked, join(home, "workspace", "parked", `${STAMP}-legacy-connectors-2`));
      assert.equal(await readFile(join(first, "earlier.txt"), "utf8"), "keep me");
      assert.deepEqual(await readdir(join(parked ?? "", "connectors")), ["github.json"]);
    });
  });

  it("when parking cannot proceed the legacy files stay where they were", async () => {
    await withTempDir(async (home) => {
      await seedLegacy(home);
      // workspace/parked exists as a file, so the parked root cannot be made.
      await mkdir(join(home, "workspace"), { recursive: true });
      await writeFile(join(home, "workspace", "parked"), "not a directory", "utf8");
      await assert.rejects(parkLegacyConnectors(home, NOW));
      assert.equal(await hasLegacyConnectors(home), true);
      assert.equal(
        await readFile(join(legacyDir(home), "github.json"), "utf8"),
        '{"token":"old"}',
      );
    });
  });
});
