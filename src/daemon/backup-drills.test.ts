/**
 * Backup / restore / migration drills.
 *
 * Fixtures are built from the formats found in git history, in temp dirs
 * only:
 * - `007fe88` (first chain): SQLite `events` table with no `extra` column,
 *   eight event types, `v: 1` envelope.
 * - `2280833` (first export): plain JSONL, one `v: 1` event per line, no
 *   manifest — today's "legacy" shape.
 * - `d9bad7b` (bundles): `chain.jsonl` + `config.json` + version 1 manifest.
 *
 * The drills prove upgrade reads/migrates those, newer-format data is
 * refused (never half-applied), partial bundles fail before anything
 * moves, and a failure after parking rolls the current state back.
 */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { importChain } from "../chain/export.js";
import { EventStore, type EventType } from "../chain/store.js";
import { createBackupBundle } from "./backup-bundle.js";
import { fileEntry } from "./backup-manifest.js";
import { verifyBackup } from "./backup-verify.js";
import { loadIdentity, saveIdentity, type Identity } from "./identity.js";
import { ensurePaths, resolvePaths, type RoanPaths } from "./paths.js";
import { openStoreWithRecovery } from "./recovery.js";
import { restoreChainBackup } from "./restore.js";

const IDENTITY: Identity = {
  nodeId: "node-a",
  chainId: "chain-a",
  token: "token-a",
  createdAt: "2026-01-01T00:00:00.000Z",
};

async function withHome(
  run: (paths: RoanPaths, store: EventStore) => Promise<void>,
): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "roan-drill-"));
  const paths = resolvePaths(home);
  await ensurePaths(paths);
  await saveIdentity(paths, IDENTITY);
  writeFileSync(paths.configFile, JSON.stringify({ model: "kept-model" }), "utf8");
  const store = EventStore.open(paths.database);
  store.append("chain-a", {
    id: "e1",
    node: "node-a",
    type: "session",
    data: { id: "s1", title: "Kept" },
  });
  store.append("chain-a", {
    id: "e2",
    node: "node-a",
    type: "message",
    data: { text: "remember", session: "s1" },
  });
  try {
    await run(paths, store);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

function readManifest(bundle: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(bundle, "manifest.json"), "utf8")) as Record<
    string,
    unknown
  >;
}

function writeManifest(bundle: string, manifest: Record<string, unknown>): void {
  writeFileSync(join(bundle, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
}

/** Recompute one manifest file entry after changing that file on purpose. */
function remanifest(bundle: string, name: string): void {
  const manifest = readManifest(bundle);
  const files = manifest["files"] as { name: string; bytes: number; sha256: string }[];
  manifest["files"] = files.map((entry) =>
    entry.name === name ? fileEntry(join(bundle, name), name) : entry,
  );
  writeManifest(bundle, manifest);
}

async function assertUntouched(paths: RoanPaths, store: EventStore): Promise<void> {
  assert.equal(store.head("chain-a"), 2, "live chain did not move");
  assert.equal((await loadIdentity(paths))?.chainId, "chain-a");
  assert.match(readFileSync(paths.configFile, "utf8"), /kept-model/);
  assert.ok(existsSync(paths.database));
}

describe("upgrade drills: old formats from git history", () => {
  it("a pre-`extra` database (007fe88 schema, eight types) migrates, bundles and restores", async () => {
    const home = mkdtempSync(join(tmpdir(), "roan-drill-old-"));
    try {
      const paths = resolvePaths(home);
      await ensurePaths(paths);
      await saveIdentity(paths, { ...IDENTITY, chainId: "chain-old" });
      writeFileSync(paths.configFile, JSON.stringify({ model: "old-model" }), "utf8");
      // The 007fe88 schema verbatim: no `extra` column.
      const old = new DatabaseSync(paths.database);
      old.exec(
        "CREATE TABLE events (chain TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, " +
          "node TEXT NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, " +
          "PRIMARY KEY (chain, seq), UNIQUE (chain, id)) STRICT",
      );
      const insert = old.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?)");
      const rows: [number, string, string, unknown][] = [
        [1, "old-1", "env", { config: { model: "old-model" } }],
        [2, "old-2", "message", { text: "from the first chain" }],
        [3, "old-3", "assistant", { text: "still here" }],
        [4, "old-4", "turn_end", { reason: "done" }],
      ];
      for (const [seq, id, type, data] of rows) {
        insert.run("chain-old", seq, id, "node-old", 1_700_000_000_000 + seq, type, JSON.stringify(data));
      }
      old.close();

      const store = EventStore.open(paths.database);
      try {
        assert.deepEqual(
          store.read("chain-old", 1, 100).map((event) => event.id),
          ["old-1", "old-2", "old-3", "old-4"],
          "old rows read back after in-place migration",
        );
        const bundle = createBackupBundle(paths, store, "chain-old");
        assert.equal(bundle.count, 4);

        // Restore that bundle into a fresh home: the full upgrade path.
        const freshHome = mkdtempSync(join(tmpdir(), "roan-drill-fresh-"));
        try {
          const fresh = resolvePaths(freshHome);
          await ensurePaths(fresh);
          const result = await restoreChainBackup(fresh, bundle.path, null);
          assert.equal(result.chainId, "chain-old");
          assert.equal(result.imported, 4);
          assert.equal(result.configRestored, true);
          const restored = EventStore.open(fresh.database);
          try {
            const events = restored.read("chain-old", 1, 100);
            assert.deepEqual(events.map((event) => event.id), ["old-1", "old-2", "old-3", "old-4"]);
            assert.deepEqual(events[1]?.data, { text: "from the first chain" });
            const added = restored.append("chain-old", {
              id: "new-1",
              node: "node-a",
              type: "message",
              data: { text: "after upgrade" },
            });
            assert.equal(added.seq, 5);
          } finally {
            restored.close();
          }
          assert.match(readFileSync(fresh.configFile, "utf8"), /old-model/);
        } finally {
          rmSync(freshHome, { recursive: true, force: true });
        }
      } finally {
        store.close();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("a legacy plain JSONL export (2280833 shape, no manifest) restores", async () => {
    await withHome(async (paths, store) => {
      const legacy = join(paths.home, "legacy.jsonl");
      const lines = [
        { v: 1, chain: "chain-legacy", seq: 1, id: "l1", node: "n", ts: 10, type: "env", data: {} },
        { v: 1, chain: "chain-legacy", seq: 2, id: "l2", node: "n", ts: 11, type: "message", data: { text: "hi" } },
      ];
      writeFileSync(legacy, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
      assert.equal(verifyBackup(legacy).kind, "legacy");
      const result = await restoreChainBackup(paths, legacy, { store, identity: IDENTITY });
      assert.equal(result.chainId, "chain-legacy");
      assert.equal(result.imported, 2);
      assert.equal(result.configRestored, false);
      assert.match(readFileSync(paths.configFile, "utf8"), /kept-model/, "no config in backup: current config stays");
    });
  });
});

describe("downgrade drills: newer formats refuse, never corrupt", () => {
  it("a version 2 manifest is refused before anything moves", async () => {
    await withHome(async (paths, store) => {
      const bundle = createBackupBundle(paths, store, "chain-a");
      const manifest = readManifest(bundle.path);
      manifest["version"] = 2;
      writeManifest(bundle.path, manifest);
      assert.throws(() => verifyBackup(bundle.path), /version 1/);
      await assert.rejects(
        restoreChainBackup(paths, bundle.path, { store, identity: IDENTITY }),
        /version 1/,
      );
      await assertUntouched(paths, store);
    });
  });

  it("a version 2 event is refused before anything moves", async () => {
    await withHome(async (paths, store) => {
      const newer = join(paths.home, "newer.jsonl");
      writeFileSync(
        newer,
        `${JSON.stringify({ v: 2, chain: "chain-a", seq: 1, id: "n1", node: "n", ts: 1, type: "message", data: {} })}\n`,
        "utf8",
      );
      assert.throws(() => verifyBackup(newer), /verification|version/);
      await assert.rejects(
        restoreChainBackup(paths, newer, { store, identity: IDENTITY }),
        /verification|version/,
      );
      await assertUntouched(paths, store);
    });
  });

  it("unknown event types and envelope fields from a newer build survive bundle + restore", async () => {
    await withHome(async (paths, store) => {
      store.append("chain-a", {
        id: "e3",
        node: "node-newer",
        type: "future_thing" as EventType,
        data: { x: 1 },
        origin: "future-build",
        sig: "deadbeef",
      });
      const bundle = createBackupBundle(paths, store, "chain-a");
      assert.equal(verifyBackup(bundle.path).count, 3, "a verified bundle must be restorable");
      const result = await restoreChainBackup(paths, bundle.path, { store, identity: IDENTITY });
      assert.equal(result.imported, 3);
      const restored = EventStore.open(paths.database);
      try {
        const event = restored.read("chain-a", 3, 1)[0];
        assert.equal(event?.type as string, "future_thing");
        assert.equal(event?.["origin"], "future-build", "unknown envelope field preserved");
        assert.equal(event?.["sig"], "deadbeef");
      } finally {
        restored.close();
      }
    });
  });

  it("a database with a newer extra column and unknown types opens without corruption", async () => {
    const home = mkdtempSync(join(tmpdir(), "roan-drill-newer-db-"));
    try {
      const dbPath = join(home, "chain.db");
      const newer = new DatabaseSync(dbPath);
      newer.exec(
        "CREATE TABLE events (chain TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, " +
          "node TEXT NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, " +
          "extra TEXT, origin TEXT, PRIMARY KEY (chain, seq), UNIQUE (chain, id)) STRICT",
      );
      newer
        .prepare("INSERT INTO events VALUES ('c', 1, 'n1', 'n', 1, 'future_thing', '{\"x\":1}', '{\"sig\":\"s\"}', 'future')")
        .run();
      newer.close();
      const store = EventStore.open(dbPath);
      try {
        const event = store.read("c", 1, 1)[0];
        assert.equal(event?.type as string, "future_thing");
        assert.equal(event?.["sig"], "s");
        assert.equal(store.append("c", { id: "n2", node: "n", type: "message", data: null }).seq, 2);
        assert.deepEqual(store.integrity(), []);
      } finally {
        store.close();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("structurally fine but unrestorable chains fail verification, not restore", async () => {
    await withHome(async (paths, store) => {
      const cases: [string, Record<string, unknown>][] = [
        ["non-token type", { v: 1, chain: "chain-a", seq: 1, id: "x1", node: "n", ts: 1, type: "Bad Type!", data: {} }],
        ["ts beyond range", { v: 1, chain: "chain-a", seq: 1, id: "x1", node: "n", ts: 253_402_300_800_000, type: "message", data: {} }],
        ["id too long", { v: 1, chain: "chain-a", seq: 1, id: "x".repeat(513), node: "n", ts: 1, type: "message", data: {} }],
      ];
      for (const [name, event] of cases) {
        const file = join(paths.home, `${name.replaceAll(" ", "-")}.jsonl`);
        writeFileSync(file, `${JSON.stringify(event)}\n`, "utf8");
        assert.throws(() => verifyBackup(file), /cannot be restored/, name);
        await assert.rejects(
          restoreChainBackup(paths, file, { store, identity: IDENTITY }),
          /cannot be restored/,
          name,
        );
      }
      await assertUntouched(paths, store);
    });
  });
});

describe("partial bundle drills", () => {
  const breakers: [string, (bundle: string) => void, RegExp][] = [
    ["missing config file", (b) => rmSync(join(b, "config.json")), /missing config\.json/],
    ["missing chain file", (b) => rmSync(join(b, "chain.jsonl")), /no chain\.jsonl/],
    ["missing manifest", (b) => rmSync(join(b, "manifest.json")), /no manifest\.json/],
    [
      "truncated chain mid-line",
      (b) => {
        const chain = readFileSync(join(b, "chain.jsonl"), "utf8");
        writeFileSync(join(b, "chain.jsonl"), chain.slice(0, chain.length - 10), "utf8");
      },
      /bytes|checksum|malformed/,
    ],
    [
      "same-size byte flip in chain",
      (b) => {
        const chain = readFileSync(join(b, "chain.jsonl"), "utf8");
        writeFileSync(join(b, "chain.jsonl"), chain.replace("remember", "remembar"), "utf8");
      },
      /checksum/,
    ],
    [
      "truncated manifest",
      (b) => writeFileSync(join(b, "manifest.json"), '{"version":1,"ki', "utf8"),
      /not valid JSON/,
    ],
    [
      "config replaced by a directory",
      (b) => {
        rmSync(join(b, "config.json"));
        mkdirSync(join(b, "config.json"));
      },
      /not a file|missing|checksum|bytes/,
    ],
    [
      "duplicate manifest file entries",
      (b) => {
        const manifest = readManifest(b);
        const files = manifest["files"] as unknown[];
        manifest["files"] = [...files, files[0]];
        writeManifest(b, manifest);
      },
      /more than once|duplicate/,
    ],
    [
      "manifest count lies with checksums fixed",
      (b) => {
        const manifest = readManifest(b);
        manifest["count"] = 1;
        writeManifest(b, manifest);
      },
      /manifest says/,
    ],
  ];

  for (const [name, breakIt, pattern] of breakers) {
    it(`${name}: verify and restore refuse, current state untouched`, async () => {
      await withHome(async (paths, store) => {
        const bundle = createBackupBundle(paths, store, "chain-a");
        breakIt(bundle.path);
        assert.throws(() => verifyBackup(bundle.path), pattern, name);
        await assert.rejects(
          restoreChainBackup(paths, bundle.path, { store, identity: IDENTITY }),
          pattern,
          name,
        );
        await assertUntouched(paths, store);
        const exportsDir = join(paths.home, "exports");
        const parked = existsSync(exportsDir)
          ? readdirSync(exportsDir).filter((entry) => entry.startsWith("parked-"))
          : [];
        assert.deepEqual(parked, [], "a refused restore parks nothing");
      });
    });
  }

  it("importChain is all-or-nothing: a bad late line leaves an empty chain", async () => {
    const home = mkdtempSync(join(tmpdir(), "roan-drill-import-"));
    try {
      const file = join(home, "chain.jsonl");
      const good = (seq: number): string =>
        JSON.stringify({ v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "n", ts: seq, type: "message", data: {} });
      writeFileSync(file, `${good(1)}\n${good(2)}\nnot json\n`, "utf8");
      const store = EventStore.open(":memory:");
      try {
        assert.throws(() => importChain(store, "c", file), /line 3/);
        assert.equal(store.head("c"), 0, "no partial import survives to be mistaken for the chain");
      } finally {
        store.close();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("restore rollback drills", () => {
  it("a failure while parking rolls the already-parked database back", async () => {
    await withHome(async (paths, store) => {
      const bundle = createBackupBundle(paths, store, "chain-a");
      // Park target for the identity is a regular file, not a directory:
      // the database parks first, then the identity rename must fail and
      // the database must come home.
      const blocker = join(paths.home, "secrets-blocker");
      writeFileSync(blocker, "not a directory", "utf8");
      const broken: RoanPaths = { ...paths, secrets: blocker };
      await assert.rejects(
        restoreChainBackup(broken, bundle.path, { store, identity: IDENTITY }),
        /could not park/,
      );
      await assertUntouched(paths, store);
    });
  });

  it("a failure after parking (config write) restores identity, database and config state", async () => {
    await withHome(async (paths, store) => {
      const bundle = createBackupBundle(paths, store, "chain-a");
      store.append("chain-a", {
        id: "e3",
        node: "node-a",
        type: "message",
        data: { text: "live only", session: "s1" },
      });
      // The live config path sits under a regular file, so writing the
      // bundle's config there fails after parking + import.
      const blocker = join(paths.home, "config-blocker");
      writeFileSync(blocker, "not a directory", "utf8");
      const broken: RoanPaths = { ...paths, configFile: join(blocker, "config.json") };
      await assert.rejects(restoreChainBackup(broken, bundle.path, { store, identity: IDENTITY }));
      assert.equal((await loadIdentity(paths))?.chainId, "chain-a");
      const reopened = EventStore.open(paths.database);
      try {
        assert.deepEqual(
          reopened.read("chain-a", 1, 100).map((event) => event.id),
          ["e1", "e2", "e3"],
          "the live chain, not the backup, is back in place",
        );
      } finally {
        reopened.close();
      }
    });
  });

  it("end-to-end: bundle, wipe to a fresh home, restore, back up again, restore again", async () => {
    await withHome(async (paths, store) => {
      const bundle = createBackupBundle(paths, store, "chain-a");
      const freshHome = mkdtempSync(join(tmpdir(), "roan-drill-e2e-"));
      try {
        const fresh = resolvePaths(freshHome);
        await ensurePaths(fresh);
        const first = await restoreChainBackup(fresh, bundle.path, null);
        assert.equal(first.imported, 2);
        assert.equal(first.parkedBackup, null, "nothing live to park on a fresh home");
        const restoredIdentity = await loadIdentity(fresh);
        assert.equal(restoredIdentity?.chainId, "chain-a");
        const restoredStore = EventStore.open(fresh.database);
        try {
          const second = createBackupBundle(fresh, restoredStore, "chain-a", Date.now() + 1000);
          assert.equal(second.count, 2);
          assert.equal(verifyBackup(second.path).sessions, 1);
          const again = await restoreChainBackup(
            fresh,
            second.path,
            { store: restoredStore, identity: restoredIdentity as Identity },
            Date.now() + 2000,
          );
          assert.equal(again.imported, 2);
          assert.ok(again.parkedBackup !== null && existsSync(again.parkedBackup));
        } finally {
          restoredStore.close();
        }
      } finally {
        rmSync(freshHome, { recursive: true, force: true });
      }
    });
  });

  it("recovery skips an unrestorable newest bundle and uses the older verified one", async () => {
    await withHome(async (paths, store) => {
      const older = createBackupBundle(paths, store, "chain-a", Date.parse("2026-12-10T03:30:00Z"));
      store.append("chain-a", {
        id: "e3",
        node: "node-a",
        type: "message",
        data: { text: "newer", session: "s1" },
      });
      const newer = createBackupBundle(paths, store, "chain-a", Date.parse("2026-12-11T03:30:00Z"));
      // Make the newest bundle structurally consistent (checksums and
      // counts fixed) but unrestorable: an out-of-range timestamp.
      const chainPath = join(newer.path, "chain.jsonl");
      const events = readFileSync(chainPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const last = events[events.length - 1] as Record<string, unknown>;
      last["ts"] = 253_402_300_800_000;
      writeFileSync(chainPath, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`, "utf8");
      remanifest(newer.path, "chain.jsonl");
      assert.throws(() => verifyBackup(newer.path), /cannot be restored/);
      assert.equal(verifyBackup(older.path).count, 2);

      store.close();
      writeFileSync(paths.database, "garbage, not sqlite", "utf8");
      const { store: recovered, report } = openStoreWithRecovery(paths, IDENTITY, () => undefined);
      try {
        assert.equal(report.recoveredChainFrom, older.path);
        assert.deepEqual(
          recovered.read("chain-a", 1, 100).map((event) => event.id),
          ["e1", "e2"],
          "recovered whole from the older bundle, never a partial newer one",
        );
      } finally {
        recovered.close();
      }
    });
  });
});
