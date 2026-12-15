import { randomBytes, randomUUID } from "node:crypto";
import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { RoanPaths } from "./paths.js";

/**
 * What makes this machine part of a chain: who this node is, which chain it
 * belongs to, and the token peers must present. Lives in secrets/, per machine.
 *
 * This file is the one fact a device may never lose or silently replace: a new
 * node id is a new device to every peer, and a new chain id is a new, empty
 * history. So it is written atomically (temp file + rename) and a corrupt file
 * is an error with the path in it, never a quiet fallback to a fresh identity.
 */
export interface Identity {
  readonly nodeId: string;
  readonly chainId: string;
  /**
   * This device's own peer secret. Peers check its hash against the
   * `device_credential` event for this node; it is never shared with or
   * learned by another device.
   */
  readonly token: string;
  readonly createdAt: string;
  /**
   * The pre-invite shared chain token, kept only while this device migrates
   * to its own secret: a peer that has not seen the credential event yet may
   * still accept it for this known node. Dropped once migration is done.
   */
  readonly legacyToken?: string;
  /**
   * The invite this device joined with, kept in secrets/ so a restart before
   * the first sync can still present it. Useless once redeemed — the chain
   * says so — and never sent anywhere except a peer handshake for this chain.
   */
  readonly inviteId?: string;
  readonly inviteSecret?: string;
}

function randomId(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

export function newIdentity(): Identity {
  return {
    nodeId: `node-${randomId(4)}`,
    chainId: randomUUID(),
    token: randomBytes(32).toString("base64url"),
    createdAt: new Date().toISOString(),
  };
}

/**
 * The identity of a device joining somebody else's chain: a fresh node id and
 * its own fresh secret — the invite proves it may join, and the peer it
 * redeems with registers this secret's hash. It never learns a shared token.
 */
export function joinIdentity(chainId: string, inviteId: string, inviteSecret: string): Identity {
  return {
    nodeId: `node-${randomId(4)}`,
    chainId,
    token: randomBytes(32).toString("base64url"),
    createdAt: new Date().toISOString(),
    inviteId,
    inviteSecret,
  };
}

export async function loadIdentity(paths: RoanPaths): Promise<Identity | null> {
  let raw: string;
  try {
    raw = await readFile(paths.identityFile, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`could not read ${paths.identityFile}: ${String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      `identity file ${paths.identityFile} is not valid JSON. It is the one file a device may not lose, ` +
        "so it is not replaced automatically: move it aside and join or create a chain again.",
    );
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`identity file ${paths.identityFile} is not an object`);
  }
  const p = parsed as Record<string, unknown>;
  for (const key of ["nodeId", "chainId", "token"] as const) {
    if (typeof p[key] !== "string" || (p[key] as string).length === 0) {
      throw new Error(`identity file ${paths.identityFile} is missing ${key}`);
    }
  }
  // Tighten a file an older writer left loose; it carries the peer token.
  await chmod(paths.identityFile, 0o600).catch(() => undefined);
  const optional = (key: string): string | undefined =>
    typeof p[key] === "string" && (p[key] as string).length > 0 ? (p[key] as string) : undefined;
  const legacyToken = optional("legacyToken");
  const inviteId = optional("inviteId");
  const inviteSecret = optional("inviteSecret");
  return {
    nodeId: p["nodeId"] as string,
    chainId: p["chainId"] as string,
    token: p["token"] as string,
    createdAt: typeof p["createdAt"] === "string" ? p["createdAt"] : new Date().toISOString(),
    ...(legacyToken === undefined ? {} : { legacyToken }),
    ...(inviteId === undefined ? {} : { inviteId }),
    ...(inviteSecret === undefined ? {} : { inviteSecret }),
  };
}

/**
 * Writes 0600 before the content lands, so the token is never world-readable.
 * The rename is what makes it atomic: a crash leaves either the previous file
 * or the new one, never a half-written identity that would read as a new device.
 */
export async function saveIdentity(paths: RoanPaths, identity: Identity): Promise<void> {
  const temp = join(
    dirname(paths.identityFile),
    `.${basename(paths.identityFile)}.${String(process.pid)}.${randomId(6)}.tmp`,
  );
  try {
    await writeFile(temp, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
    await chmod(temp, 0o600);
    await rename(temp, paths.identityFile);
  } catch (err) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function createIdentity(paths: RoanPaths): Promise<Identity> {
  const identity = newIdentity();
  await saveIdentity(paths, identity);
  return identity;
}
