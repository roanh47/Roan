import { mkdir, readdir, rename, rmdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

/** The home on every platform: `~/.Roan`, capital R. */
const HOME_DIR = ".Roan";
/** Installs from before the capital-R decision live here; moved once at boot. */
const LEGACY_HOME_DIR = ".roan";

/** Every path the app owns. `ROAN_HOME` exists for tests, not for users. */
export interface RoanPaths {
  readonly home: string;
  readonly secrets: string;
  /** The agent's own desk: what it writes here stays on this machine. */
  readonly workspace: string;
  /** The folder whose contents ride the chain as events. */
  readonly syncedWorkspace: string;
  /** Machine state the agent owns but never reads as content: the chain, the db. */
  readonly state: string;
  readonly database: string;
  readonly configFile: string;
  readonly identityFile: string;
}

export function resolvePaths(home = process.env["ROAN_HOME"] ?? join(homedir(), HOME_DIR)): RoanPaths {
  return {
    home,
    secrets: join(home, "secrets"),
    workspace: join(home, "workspace"),
    syncedWorkspace: join(home, "synced-workspace"),
    state: join(home, "state"),
    database: join(home, "state", "chain.db"),
    configFile: join(home, "config.json"),
    identityFile: join(home, "secrets", "identity.json"),
  };
}

/**
 * Ends the `~/.roan` / `~/.Roan` split, once, before anything opens the database.
 *
 * There is one home and it is `~/.Roan`: the folder that holds the data is the
 * capital one, on every machine. A pre-capital install is renamed once; when
 * both folders exist (the bug that made two homes on one machine) the legacy
 * contents are merged into the capital home without deleting anything, and the
 * legacy folder is archived next to it. When both sides hold a chain of their
 * own, nothing is guessed: the caller is told, and a human decides.
 *
 * Only a home named `.Roan` is migrated: its legacy sibling is the lowercase
 * `.roan` in the same parent. An explicit `ROAN_HOME` with another name owns
 * its layout. Android's `filesDir/.Roan` matches by name — the Kotlin side
 * renames first, so the attempt here finds no legacy and does nothing.
 */
export type LegacyHomeOutcome = "moved" | "merged" | "new-only" | "none" | "both" | "env";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** A timestamp safe in a filename, so archived entries can sit next to the live ones. */
function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/**
 * Move every entry of `from` into `to`, recursively, never deleting: a name
 * that already exists in the capital home is archived next to itself first.
 */
async function mergeHome(from: string, to: string, mark: string): Promise<void> {
  for (const name of await readdir(from)) {
    const source = join(from, name);
    const target = join(to, name);
    if (!(await exists(target))) {
      await rename(source, target);
      continue;
    }
    const sourceStat = await stat(source);
    const targetStat = await stat(target);
    if (sourceStat.isDirectory() && targetStat.isDirectory()) {
      await mergeHome(source, target, mark);
      await rmdir(source).catch(() => undefined);
      continue;
    }
    await rename(target, `${target}.pre-merge-${mark}`);
    await rename(source, target);
  }
}

export async function migrateLegacyHome(paths: RoanPaths): Promise<LegacyHomeOutcome> {
  if (basename(paths.home) !== HOME_DIR) return "env";
  const legacy = join(dirname(paths.home), LEGACY_HOME_DIR);
  const legacyExists = await exists(legacy);
  const homeExists = await exists(paths.home);
  if (!legacyExists) return homeExists ? "new-only" : "none";
  if (!homeExists) {
    // Rename, so the chain, the keys and the workspace move in one step.
    await rename(legacy, paths.home);
    return "moved";
  }

  // Both exist. Two chains cannot be joined, so if each side has a chain of its
  // own this is a decision for the owner; otherwise the merge is safe.
  const homeHasChain = (await exists(join(paths.home, "secrets", "identity.json"))) || (await exists(paths.database));
  const legacyHasChain = (await exists(join(legacy, "secrets", "identity.json"))) || (await exists(join(legacy, "state", "chain.db")));
  if (homeHasChain && legacyHasChain) return "both";

  const mark = stamp();
  await mergeHome(legacy, paths.home, mark);
  if (await exists(legacy)) await rename(legacy, `${legacy}.merged-${mark}`);
  return "merged";
}

/**
 * The workspace used to hold the chain database, which made "what the agent
 * writes" and "what the machine owns" the same folder. They are not: `state/`
 * is machine bookkeeping, `workspace/` is the agent's desk. This moves the
 * database once, before anything opens it — a rename, nothing copied — and
 * leaves any other workspace content where it is.
 *
 * A database already in `state/` means the move happened; the one in
 * `workspace/` is then a leftover to leave alone.
 */
export async function migrateStateSplit(paths: RoanPaths): Promise<"moved" | "none" | "both"> {
  const exists = async (path: string): Promise<boolean> => {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  };
  const oldDb = join(paths.workspace, "chain.db");
  const newDb = paths.database;
  const oldExists = await exists(oldDb);
  const newExists = await exists(newDb);
  if (!oldExists) return "none";
  if (newExists) return "both";
  await mkdir(paths.state, { recursive: true });
  // WAL and SHM belong to the database: they move with it, or the chain comes
  // back with a torn tail on a machine that still has them cached.
  for (const suffix of ["", "-wal", "-shm"]) {
    const live = `${oldDb}${suffix}`;
    if (await exists(live)) await rename(live, `${newDb}${suffix}`);
  }
  return "moved";
}

export async function ensurePaths(paths: RoanPaths): Promise<void> {
  for (const dir of [paths.home, paths.secrets, paths.workspace, paths.syncedWorkspace, paths.state]) {
    await mkdir(dir, { recursive: true });
  }
}
