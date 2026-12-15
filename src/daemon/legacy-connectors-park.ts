import { mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";


export function legacyDir(home: string): string {
  return join(home, "secrets", "connectors");
}

/** True when legacy connector files are waiting (for the no-chain boot log). */
export async function hasLegacyConnectors(home: string): Promise<boolean> {
  try {
    return (await readdir(legacyDir(home))).length > 0;
  } catch {
    return false;
  }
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
