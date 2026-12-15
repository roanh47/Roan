/**
 * The hooks trust gate.
 *
 * `hooks.json` travels with the synced env, so a hook written on one device
 * would run shell commands on every other device the moment it syncs. That
 * is too much trust to inherit silently: hooks only run on a device after
 * the owner approved the exact file content on that device. Approval is
 * keyed by the SHA-256 of the file, so any edit — local or synced — drops
 * back to untrusted until approved again. The approval record lives in
 * `state/` (machine state, never synced): trust is per device by design.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { HookConfig } from "./run.js";

export interface HooksStatus {
  /** True when a hooks.json exists in the home. */
  readonly present: boolean;
  /** True when this device approved the current file content. */
  readonly trusted: boolean;
  /** SHA-256 of the current file, or null when absent/unreadable. */
  readonly hash: string | null;
  /** Hook points and their commands, for the approval screen. */
  readonly hooks: HookConfig;
}

function trustFile(stateDir: string): string {
  return join(stateDir, "hooks-trust.json");
}

export function hashHooks(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/** Parses hooks.json content; only string arrays survive, as before. */
export function parseHooks(raw: string): HookConfig {
  const parsed: unknown = JSON.parse(raw);
  const clean: Record<string, string[]> = {};
  if (typeof parsed === "object" && parsed !== null) {
    for (const [point, value] of Object.entries(parsed)) {
      if (Array.isArray(value)) {
        clean[point] = value.filter((item): item is string => typeof item === "string");
      }
    }
  }
  return clean;
}

async function approvedHash(stateDir: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(trustFile(stateDir), "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const hash = (parsed as Record<string, unknown>)["hash"];
      if (typeof hash === "string") return hash;
    }
  } catch {
    // No approval on this device yet.
  }
  return null;
}

/** What the approval screen shows: present, trusted, and the commands. */
export async function hooksStatus(home: string, stateDir: string): Promise<HooksStatus> {
  let raw: string;
  try {
    raw = await readFile(join(home, "hooks.json"), "utf8");
  } catch {
    return { present: false, trusted: false, hash: null, hooks: {} };
  }
  const hash = hashHooks(raw);
  let hooks: HookConfig = {};
  try {
    hooks = parseHooks(raw);
  } catch {
    hooks = {};
  }
  return { present: true, trusted: (await approvedHash(stateDir)) === hash, hash, hooks };
}

/** Approves the current hooks.json content on this device. */
export async function trustHooks(home: string, stateDir: string): Promise<HooksStatus> {
  const status = await hooksStatus(home, stateDir);
  if (!status.present || status.hash === null) {
    throw new Error("there is no hooks.json to trust");
  }
  const file = trustFile(stateDir);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify({ hash: status.hash, trustedAt: new Date().toISOString() }, null, 2)}\n`, {
    mode: 0o600,
  });
  return { ...status, trusted: true };
}

/** Drops this device's approval; hooks stop running here immediately. */
export async function untrustHooks(stateDir: string): Promise<void> {
  await rm(trustFile(stateDir), { force: true });
}

/**
 * The hooks a turn may run: the parsed config when this device approved the
 * exact content, null otherwise (absent, unparseable, or untrusted).
 */
export async function loadTrustedHooks(home: string, stateDir: string): Promise<HookConfig | null> {
  const status = await hooksStatus(home, stateDir);
  if (!status.present || !status.trusted) return null;
  return status.hooks;
}
