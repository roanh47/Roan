import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Shared plumbing for the synced connector config files (`github.json`,
 * `webhooks.json`, `generate.json`): owner-only JSON in the agent home,
 * merged patches that refuse to overwrite a malformed file, and secrets
 * that are reported only as set-or-not. See connector-config.ts.
 */

export type Json = Record<string, unknown>;

export interface ReadResult {
  readonly value: Json;
  /** Why the file could not be read as an object, or null. Never its content. */
  readonly problem: string | null;
}

export async function readJson(home: string, file: string): Promise<ReadResult> {
  let raw: string;
  try {
    raw = await readFile(join(home, file), "utf8");
  } catch {
    return { value: {}, problem: null };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { value: {}, problem: `${file} is not a JSON object` };
    }
    return { value: parsed as Json, problem: null };
  } catch {
    return { value: {}, problem: `${file} is not valid JSON` };
  }
}

/** Owner-only write, chmod after: an existing loose file keeps its mode otherwise. */
export async function writeJson(home: string, file: string, value: Json): Promise<void> {
  await mkdir(home, { recursive: true });
  const target = join(home, file);
  await writeFile(target, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(target, 0o600).catch(() => undefined);
}

export function secretOf(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Merge a patch into a config file, refusing to overwrite a malformed one. */
export async function patchJson(home: string, file: string, patch: (value: Json) => void): Promise<void> {
  const current = await readJson(home, file);
  if (current.problem !== null) {
    throw new Error(`${current.problem}; remove the file or fix it before saving here`);
  }
  patch(current.value);
  await writeJson(home, file, current.value);
}
