/**
 * The per-device credential for the control socket.
 *
 * The control socket is the whole app: whoever speaks it can read the
 * chain, send messages, approve tools and change settings. Loopback alone
 * never proved the caller was the app — any local process, and any website
 * the owner visited (a page can open a WebSocket to 127.0.0.1), could
 * speak it. So the daemon requires a secret that only this device holds:
 * 32 random bytes, hex, in `secrets/control-token`, mode 0600, generated
 * on first start and never synced, logged, or put in the chain. It is
 * device identity material, the same exception as the node id (rule 9):
 * another device has its own, and knowing yours proves nothing there.
 *
 * How the first-party UI gets it, without widening the audience:
 * - Desktop shell: reads (or creates) the file itself and hands the value
 *   to its own webview; the daemon adopts the file that is already there.
 * - Android: the activity reads the file and hands it to its webview.
 * - A browser on this device: the daemon injects it into the page it
 *   serves, only on loopback requests. A tailnet browser gets the page
 *   without it and must be given the token once (`?control=…`), which the
 *   page strips from the address and keeps for the tab session.
 * - Local clients (CLI, SDK): read the file, like any same-user tool.
 *
 * Honest limits: a process running as the owner can read the file or
 * fetch the loopback page, so this does not defend against the owner's
 * own account being compromised. It defends against other OS users,
 * sandboxed apps that can reach loopback but not the home, malicious
 * websites, and tailnet peers — who previously had implicit control.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { RoanPaths } from "./paths.js";

/** 64 lowercase hex characters: 32 bytes, and a legal WebSocket subprotocol. */
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

/** The subprotocol the app offers alongside the token itself. */
export const CONTROL_SUBPROTOCOL = "roan-control";

export function controlTokenFile(paths: RoanPaths): string {
  return join(paths.secrets, "control-token");
}

export function isControlToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

/**
 * The token this device already holds, or a fresh one written 0600 before
 * the content lands (temp file + rename, like the identity). A corrupt
 * file is replaced, not fatal: unlike the identity, a new control token
 * only means clients re-read the file — it is not who the device is.
 */
export async function loadOrCreateControlToken(paths: RoanPaths): Promise<string> {
  const file = controlTokenFile(paths);
  try {
    const existing = (await readFile(file, "utf8")).trim();
    if (isControlToken(existing)) {
      // A file another writer (the shell, an older version) left loose is
      // tightened on adoption, not trusted at whatever mode it arrived in.
      await chmod(file, 0o600).catch(() => undefined);
      return existing;
    }
  } catch {
    // Missing is the normal first start; anything else, regenerate below.
  }
  const token = randomBytes(32).toString("hex");
  await mkdir(dirname(file), { recursive: true });
  const temp = join(dirname(file), `.${basename(file)}.${String(process.pid)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(temp, `${token}\n`, { mode: 0o600 });
    await chmod(temp, 0o600);
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  return token;
}

/**
 * Constant-time compare. Both sides are hashed first, so neither the
 * length nor any prefix of the expected token leaks through timing: a
 * wrong-length guess costs the same work as a same-length one.
 */
export function controlTokenMatches(presented: string | null | undefined, expected: string): boolean {
  if (typeof presented !== "string" || presented.length === 0 || expected.length === 0) return false;
  const a = createHash("sha256").update(presented, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

/**
 * The token a control client presented, from whichever channel it used:
 * the WebSocket subprotocol list (what browsers can set), an
 * `Authorization: Bearer` header (local tools), or a `?control=` query
 * (the manual tailnet-browser path). Null when it presented none.
 */
export function presentedControlToken(req: {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly url?: string;
}): string | null {
  const protocols = req.headers["sec-websocket-protocol"];
  if (typeof protocols === "string") {
    for (const entry of protocols.split(",")) {
      const candidate = entry.trim();
      if (candidate.length > 0 && candidate !== CONTROL_SUBPROTOCOL) return candidate;
    }
  }
  const authorization = req.headers["authorization"];
  if (typeof authorization === "string") {
    const match = /^bearer\s+(.+)$/i.exec(authorization.trim());
    if (match?.[1] !== undefined) return match[1].trim();
  }
  try {
    const control = new URL(req.url ?? "/", "http://localhost").searchParams.get("control");
    if (control !== null && control.length > 0) return control;
  } catch {
    // A malformed url presents nothing.
  }
  return null;
}
