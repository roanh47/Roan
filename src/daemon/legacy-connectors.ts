import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { isConnectionId, loadConnectionToken } from "./connection-tokens.js";
import { loadGithubToken, saveGithubToken } from "./connector-config.js";

/**
 * Migrating connector tokens out of `secrets/connectors/`.
 *
 * Older versions kept sign-ins there, per device, which breaks rule 9:
 * connecting a service on one device must sign in all of them. At boot —
 * only when this device already belongs to a chain, never while joining
 * one (rule 10: a joiner adopts, it does not push its local state up; the
 * join path parks these files aside instead) — each legacy file moves to
 * its synced home: `github` into `github.json`, the rest into
 * `mcp/tokens/<name>.json` when that connection exists on the chain.
 *
 * Nothing is guessed and nothing is lost: a different token already in the
 * synced home is a conflict (reported by name, never by value, legacy file
 * left in place), a malformed file is reported and left, and a name with
 * no matching connection is left for a later boot. Success publishes the
 * env first and only then deletes the legacy file, so a failed publish
 * retries cleanly next boot. Running it twice is a no-op.
 */

export interface LegacyMigrationReport {
  /** Names moved into the synced home and deleted from `secrets/`. */
  readonly migrated: string[];
  /** Names whose synced home already holds a different token. Left in place. */
  readonly conflicts: string[];
  /** Names that could not be read as a token file. Left in place. */
  readonly malformed: string[];
  /** Names with no matching connection on the chain. Left in place. */
  readonly skipped: string[];
  readonly publishError: string | null;
}

export interface LegacyMigrationOptions {
  readonly home: string;
  /** Connection ids that exist on the chain (from the folded MCP servers). */
  readonly connectionIds: ReadonlySet<string>;
  /** Publish the env after writing targets, before deleting legacy files. */
  readonly publish?: () => Promise<void>;
  readonly log?: (message: string) => void;
}

function legacyDir(home: string): string {
  return join(home, "secrets", "connectors");
}

type Json = Record<string, unknown>;

async function readJsonFile(path: string): Promise<{ value: Json | null; exists: boolean }> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return { value: null, exists: false };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { value: null, exists: true };
    }
    return { value: parsed as Json, exists: true };
  } catch {
    return { value: null, exists: true };
  }
}

function tokenOf(value: Json | null): string | null {
  const token = value?.["token"];
  return typeof token === "string" && token.trim().length > 0 ? token.trim() : null;
}

/** True when legacy connector files are waiting (for the no-chain boot log). */
export async function hasLegacyConnectors(home: string): Promise<boolean> {
  try {
    return (await readdir(legacyDir(home))).length > 0;
  } catch {
    return false;
  }
}

export async function migrateLegacyConnectors(
  options: LegacyMigrationOptions,
): Promise<LegacyMigrationReport> {
  const { home, connectionIds } = options;
  const log = options.log ?? (() => undefined);
  const report: {
    migrated: string[];
    conflicts: string[];
    malformed: string[];
    skipped: string[];
    publishError: string | null;
  } = { migrated: [], conflicts: [], malformed: [], skipped: [], publishError: null };

  let names: string[];
  try {
    names = (await readdir(legacyDir(home))).sort();
  } catch {
    return report;
  }

  const done: { name: string; path: string }[] = [];
  for (const fileName of names) {
    const legacyPath = join(legacyDir(home), fileName);
    const name = fileName.endsWith(".json") ? fileName.slice(0, -".json".length) : "";
    if (name.length === 0 || !isConnectionId(name)) {
      report.malformed.push(fileName);
      log(`legacy connectors: ${fileName} is not a connector token file; left in secrets/connectors/`);
      continue;
    }
    const legacy = await readJsonFile(legacyPath);
    const token = tokenOf(legacy.value);
    if (legacy.value === null || token === null) {
      report.malformed.push(name);
      log(`legacy connectors: ${name} could not be read as a token; left in secrets/connectors/`);
      continue;
    }

    if (name === "github") {
      const target = await readJsonFile(join(home, "github.json"));
      if (target.exists && target.value === null) {
        report.conflicts.push(name);
        log("legacy connectors: github.json is unreadable; the legacy github token is left in place");
        continue;
      }
      const existing = await loadGithubToken(home);
      if (existing !== null && existing !== token) {
        report.conflicts.push(name);
        log("legacy connectors: github already has a different token in github.json; legacy file left in place");
        continue;
      }
      if (existing === null) await saveGithubToken(home, token);
      done.push({ name, path: legacyPath });
      continue;
    }

    if (!connectionIds.has(name)) {
      report.skipped.push(name);
      log(`legacy connectors: no connection named ${name} on this chain; its token is left in place`);
      continue;
    }
    const targetPath = join(home, "mcp", "tokens", `${name}.json`);
    const target = await readJsonFile(targetPath);
    if (target.exists && target.value === null) {
      report.conflicts.push(name);
      log(`legacy connectors: mcp/tokens/${name}.json is unreadable; the legacy token is left in place`);
      continue;
    }
    const existing = await loadConnectionToken(home, name);
    if (existing !== null && existing !== token) {
      report.conflicts.push(name);
      log(`legacy connectors: ${name} already has a different token; legacy file left in place`);
      continue;
    }
    if (existing === null) {
      // The whole legacy object, so a browser sign-in keeps what renews it.
      await mkdir(join(home, "mcp", "tokens"), { recursive: true });
      await writeFile(targetPath, `${JSON.stringify(legacy.value)}\n`, { encoding: "utf8", mode: 0o600 });
      await chmod(targetPath, 0o600).catch(() => undefined);
    }
    done.push({ name, path: legacyPath });
  }

  if (done.length === 0) return report;

  // Publish before deleting: if publishing fails, the legacy files stay and
  // the next boot retries (the targets already hold the same tokens, which
  // the conflict check above treats as success).
  if (options.publish !== undefined) {
    try {
      await options.publish();
    } catch (error) {
      report.publishError = error instanceof Error ? error.message : String(error);
      log(`legacy connectors: publishing the migrated tokens failed (${report.publishError}); legacy files kept for the next boot`);
      return report;
    }
  }
  for (const entry of done) {
    await rm(entry.path, { force: true });
    report.migrated.push(entry.name);
    log(`legacy connectors: ${entry.name} token moved into the synced env`);
  }
  return report;
}

/**
 * Park legacy connector files aside before joining a chain (rule 10): a
 * joiner adopts the chain's sign-ins and must not push its own up, now or
 * at the next boot's migration. Moved, never deleted. Returns the parked
 * directory, or null when there was nothing to park.
 */
export async function parkLegacyConnectors(
  home: string,
  now: Date = new Date(),
): Promise<string | null> {
  if (!(await hasLegacyConnectors(home))) return null;
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const parkedRoot = join(home, "workspace", "parked");
  await mkdir(parkedRoot, { recursive: true });
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const directory = join(
      parkedRoot,
      attempt === 1 ? `${stamp}-legacy-connectors` : `${stamp}-legacy-connectors-${String(attempt)}`,
    );
    try {
      await mkdir(directory);
    } catch {
      continue;
    }
    await rename(legacyDir(home), join(directory, "connectors"));
    return directory;
  }
  throw new Error(`could not park legacy connector tokens under ${parkedRoot}`);
}
