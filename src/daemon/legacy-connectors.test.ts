import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import { loadConnectionToken } from "./connection-tokens.js";
import { loadGithubToken } from "./connector-config.js";
import { migrateLegacyConnectors, parkLegacyConnectors } from "./legacy-connectors.js";

async function withHome(
  files: Record<string, string>,
  run: (home: string) => Promise<void>,
): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "roan-legacy-connectors-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const target = join(home, relPath);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const legacy = (name: string): string => join("secrets", "connectors", `${name}.json`);

describe("legacy connector migration", () => {
  it("moves the github token into github.json, publishes, then deletes the legacy file", async () => {
    await withHome(
      {
        [legacy("github")]: JSON.stringify({ token: "ghp-legacy" }),
        "github.json": JSON.stringify({ note: "keep me" }),
      },
      async (home) => {
        let publishedWithLegacyPresent = false;
        const logs: string[] = [];
        const report = await migrateLegacyConnectors({
          home,
          connectionIds: new Set(),
          log: (message) => logs.push(message),
          publish: async () => {
            publishedWithLegacyPresent = await exists(join(home, legacy("github")));
            assert.equal(await loadGithubToken(home), "ghp-legacy", "target written before publish");
          },
        });
        assert.deepEqual(report.migrated, ["github"]);
        assert.equal(publishedWithLegacyPresent, true, "publish happens before the delete");
        assert.equal(await exists(join(home, legacy("github"))), false);
        const github = JSON.parse(await readFile(join(home, "github.json"), "utf8")) as Record<string, unknown>;
        assert.equal(github["note"], "keep me");
        if (process.platform !== "win32") {
          assert.equal((await stat(join(home, "github.json"))).mode & 0o777, 0o600);
        }
        assert.ok(!logs.join("\n").includes("ghp-legacy"), "logs never carry the token");

        // Idempotent: a second boot finds nothing and does not publish.
        let publishedAgain = false;
        const second = await migrateLegacyConnectors({
          home,
          connectionIds: new Set(),
          publish: async () => {
            publishedAgain = true;
          },
        });
        assert.deepEqual(second.migrated, []);
        assert.equal(publishedAgain, false);
      },
    );
  });

  it("moves a matching connection's whole sign-in into mcp/tokens", async () => {
    await withHome(
      {
        [legacy("linear")]: JSON.stringify({
          token: "lin-legacy",
          refreshToken: "lin-refresh",
          clientId: "client-1",
        }),
      },
      async (home) => {
        const report = await migrateLegacyConnectors({
          home,
          connectionIds: new Set(["linear"]),
          publish: async () => undefined,
        });
        assert.deepEqual(report.migrated, ["linear"]);
        assert.equal(await loadConnectionToken(home, "linear"), "lin-legacy");
        const stored = JSON.parse(
          await readFile(join(home, "mcp", "tokens", "linear.json"), "utf8"),
        ) as Record<string, unknown>;
        assert.equal(stored["refreshToken"], "lin-refresh", "what renews the sign-in travels too");
        assert.equal(await exists(join(home, legacy("linear"))), false);
        if (process.platform !== "win32") {
          assert.equal((await stat(join(home, "mcp", "tokens", "linear.json"))).mode & 0o777, 0o600);
        }
      },
    );
  });

  it("leaves a token with no matching connection, and reports it by name", async () => {
    await withHome({ [legacy("linear")]: JSON.stringify({ token: "lin-legacy" }) }, async (home) => {
      const logs: string[] = [];
      const report = await migrateLegacyConnectors({
        home,
        connectionIds: new Set(["github"]),
        log: (message) => logs.push(message),
      });
      assert.deepEqual(report.skipped, ["linear"]);
      assert.deepEqual(report.migrated, []);
      assert.equal(await exists(join(home, legacy("linear"))), true);
      assert.ok(!logs.join("\n").includes("lin-legacy"));
    });
  });

  it("a different existing token is a conflict: reported, legacy left, target untouched", async () => {
    await withHome(
      {
        [legacy("github")]: JSON.stringify({ token: "ghp-legacy" }),
        "github.json": JSON.stringify({ token: "ghp-current" }),
        [legacy("linear")]: JSON.stringify({ token: "lin-legacy" }),
        "mcp/tokens/linear.json": JSON.stringify({ token: "lin-current" }),
      },
      async (home) => {
        let published = false;
        const logs: string[] = [];
        const report = await migrateLegacyConnectors({
          home,
          connectionIds: new Set(["linear"]),
          log: (message) => logs.push(message),
          publish: async () => {
            published = true;
          },
        });
        assert.deepEqual(report.conflicts.sort(), ["github", "linear"]);
        assert.deepEqual(report.migrated, []);
        assert.equal(published, false);
        assert.equal(await loadGithubToken(home), "ghp-current");
        assert.equal(await loadConnectionToken(home, "linear"), "lin-current");
        assert.equal(await exists(join(home, legacy("github"))), true);
        assert.equal(await exists(join(home, legacy("linear"))), true);
        const joined = logs.join("\n");
        for (const secret of ["ghp-legacy", "ghp-current", "lin-legacy", "lin-current"]) {
          assert.ok(!joined.includes(secret), `log must not carry ${secret}`);
        }
      },
    );
  });

  it("the same token already synced is success, not a conflict", async () => {
    await withHome(
      {
        [legacy("github")]: JSON.stringify({ token: "ghp-same" }),
        "github.json": JSON.stringify({ token: "ghp-same" }),
      },
      async (home) => {
        const report = await migrateLegacyConnectors({ home, connectionIds: new Set() });
        assert.deepEqual(report.migrated, ["github"]);
        assert.equal(await exists(join(home, legacy("github"))), false);
      },
    );
  });

  it("malformed legacy files and unreadable targets are reported and left", async () => {
    await withHome(
      {
        [legacy("github")]: "{not json",
        [legacy("linear")]: JSON.stringify({ refreshToken: "no-token-here" }),
        "secrets/connectors/notes.txt": "hello",
        [legacy("stripe")]: JSON.stringify({ token: "stripe-legacy" }),
        "mcp/tokens/stripe.json": "{broken",
      },
      async (home) => {
        const report = await migrateLegacyConnectors({
          home,
          connectionIds: new Set(["linear", "stripe"]),
        });
        assert.deepEqual(report.malformed.sort(), ["github", "linear", "notes.txt"]);
        assert.deepEqual(report.conflicts, ["stripe"]);
        assert.deepEqual(report.migrated, []);
        for (const name of ["github", "linear", "stripe"]) {
          assert.equal(await exists(join(home, legacy(name))), true, `${name} left in place`);
        }
      },
    );
  });

  it("a failed publish keeps the legacy file; the next boot finishes the job", async () => {
    await withHome({ [legacy("github")]: JSON.stringify({ token: "ghp-legacy" }) }, async (home) => {
      const failed = await migrateLegacyConnectors({
        home,
        connectionIds: new Set(),
        publish: async () => {
          throw new Error("chain store is closed");
        },
      });
      assert.equal(failed.publishError, "chain store is closed");
      assert.deepEqual(failed.migrated, []);
      assert.equal(await exists(join(home, legacy("github"))), true, "legacy kept for retry");
      assert.equal(await loadGithubToken(home), "ghp-legacy", "target was still written");

      const retried = await migrateLegacyConnectors({
        home,
        connectionIds: new Set(),
        publish: async () => undefined,
      });
      assert.deepEqual(retried.migrated, ["github"]);
      assert.equal(await exists(join(home, legacy("github"))), false);
    });
  });

  it("parking moves the whole legacy folder aside, untouched", async () => {
    await withHome({ [legacy("github")]: JSON.stringify({ token: "ghp-legacy" }) }, async (home) => {
      const parked = await parkLegacyConnectors(home, new Date("2026-12-15T00:00:00Z"));
      assert.ok(parked !== null && parked.includes("legacy-connectors"));
      assert.equal(await exists(join(home, legacy("github"))), false);
      const kept = JSON.parse(
        await readFile(join(parked, "connectors", "github.json"), "utf8"),
      ) as Record<string, unknown>;
      assert.equal(kept["token"], "ghp-legacy", "parked, not deleted");
      assert.equal(await parkLegacyConnectors(home), null, "nothing left to park");
    });
  });
});
