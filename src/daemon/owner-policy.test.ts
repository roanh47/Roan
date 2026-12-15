import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import { withTempDir } from "../testing/temp-dir.js";
import { loadOwnerPolicy } from "./owner-policy.js";

describe("owner policy", () => {
  it("a missing policy.json is silent and null", async () => {
    await withTempDir(async (home) => {
      const logs: string[] = [];
      const policy = await loadOwnerPolicy(home, join(home, "ws"), {
        fullDisk: false,
        log: (message) => logs.push(message),
      });
      assert.equal(policy, null);
      assert.deepEqual(logs, []);
    });
  });

  it("a valid policy loads against the turn workspace and logs once", async () => {
    await withTempDir(async (home) => {
      const workspace = join(home, "synced-workspace");
      await writeFile(
        join(home, "policy.json"),
        JSON.stringify({ tools: { run_shell: "deny" }, extraDenyDirs: ["/private"] }),
        "utf8",
      );
      const logs: string[] = [];
      const policy = await loadOwnerPolicy(home, workspace, {
        fullDisk: true,
        log: (message) => logs.push(message),
      });
      assert.ok(policy !== null);
      assert.equal(policy.tools["run_shell"], "deny");
      assert.equal(policy.workspace, workspace);
      assert.equal(policy.fullDisk, true);
      assert.deepEqual(policy.extraDenyDirs, ["/private"]);
      assert.deepEqual(logs, ["policy: loaded policy.json"]);
    });
  });

  it("malformed JSON is ignored with a logged reason, never a boot failure", async () => {
    await withTempDir(async (home) => {
      await writeFile(join(home, "policy.json"), "{nope", "utf8");
      const logs: string[] = [];
      const policy = await loadOwnerPolicy(home, home, {
        fullDisk: false,
        log: (message) => logs.push(message),
      });
      assert.equal(policy, null);
      assert.equal(logs.length, 1);
      assert.match(logs[0] ?? "", /^policy: ignored policy\.json \(/);
    });
  });

  it("a wrong decision word is ignored and the log names the field", async () => {
    await withTempDir(async (home) => {
      await writeFile(
        join(home, "policy.json"),
        JSON.stringify({ tools: { run_shell: "maybe" } }),
        "utf8",
      );
      const logs: string[] = [];
      const policy = await loadOwnerPolicy(home, home, {
        fullDisk: false,
        log: (message) => logs.push(message),
      });
      assert.equal(policy, null);
      assert.match(logs[0] ?? "", /policy\.tools\.run_shell must be "allow", "ask" or "deny"/);
    });
  });

  it("a non-object policy file is ignored, not defaulted", async () => {
    await withTempDir(async (home) => {
      await writeFile(join(home, "policy.json"), JSON.stringify(["run_shell"]), "utf8");
      const logs: string[] = [];
      const policy = await loadOwnerPolicy(home, home, {
        fullDisk: false,
        log: (message) => logs.push(message),
      });
      assert.equal(policy, null);
      assert.match(logs[0] ?? "", /policy must be a JSON object/);
    });
  });
});
