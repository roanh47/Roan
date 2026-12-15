/**
 * Config recovery: a corrupt config.json is quarantined and restored
 * from the chain's synced env snapshot first (peer resync in miniature),
 * then the newest verified backup bundle — never silently replaced
 * with defaults. See recovery.ts for the chain side.
 */
import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomicSync } from "../chain/atomic-file.js";
import { readAllEvents, type EventStore } from "../chain/store.js";
import { latestVerifiedBackup } from "./backup-bundle.js";
import { sha256Hex } from "./backup-manifest.js";
import type { Identity } from "./identity.js";
import type { RoanPaths } from "./paths.js";
import {
  quarantineFile,
  recoveryGuidance,
  type RecoveryReport,
} from "./recovery.js";

type Log = (message: string) => void;

/** The config inside the newest env snapshot in the chain, checksum-checked. */
function configFromChain(store: EventStore, chainId: string): string | null {
  const events = readAllEvents(store, chainId);
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event === undefined || event.type !== "env") continue;
    const data = event.data as { snapshot?: { entries?: unknown } } | null;
    const entries = data?.snapshot?.entries;
    if (!Array.isArray(entries)) continue;
    for (const entry of entries as unknown[]) {
      if (typeof entry !== "object" || entry === null) continue;
      const record = entry as Record<string, unknown>;
      if (record["path"] !== "config.json" || typeof record["content"] !== "string") continue;
      const text =
        record["encoding"] === "base64"
          ? Buffer.from(record["content"], "base64").toString("utf8")
          : record["content"];
      if (typeof record["sha256"] === "string" && sha256Hex(text) !== record["sha256"]) continue;
      try {
        const parsed = JSON.parse(text) as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return text;
      } catch {
        continue;
      }
    }
  }
  return null;
}

/**
 * Make config.json readable whole, or refuse. A corrupt config is
 * quarantined and recovered from the chain's env snapshot first (the
 * synced copy, peer resync in miniature), then the newest bundle.
 */
export function recoverConfig(
  paths: RoanPaths,
  store: EventStore,
  identity: Identity | null,
  log: Log,
  now = Date.now(),
): RecoveryReport {
  const quarantined: string[] = [];
  const done = (from: string | null): RecoveryReport => ({
    quarantined,
    recoveredChainFrom: null,
    recoveredConfigFrom: from,
  });
  let corrupt = false;
  if (existsSync(paths.configFile)) {
    try {
      const parsed = JSON.parse(readFileSync(paths.configFile, "utf8")) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return done(null);
      corrupt = true;
    } catch {
      corrupt = true;
    }
  }
  if (!corrupt && identity === null) return done(null);
  if (corrupt) {
    const target = quarantineFile(paths, paths.configFile, now, quarantined);
    log(`recovery: config.json was corrupt; quarantined to ${target}`);
  }
  if (identity !== null) {
    const fromChain = configFromChain(store, identity.chainId);
    if (fromChain !== null) {
      writeFileAtomicSync(paths.configFile, fromChain.endsWith("\n") ? fromChain : `${fromChain}\n`);
      log("recovery: config.json restored from the chain's synced env snapshot");
      return done("chain env snapshot");
    }
    const bundle = latestVerifiedBackup(paths, identity.chainId);
    if (bundle?.verified.configPath != null) {
      writeFileAtomicSync(paths.configFile, readFileSync(bundle.verified.configPath));
      log(`recovery: config.json restored from backup bundle ${bundle.info.path}`);
      return done(bundle.info.path);
    }
  }
  if (!corrupt) return done(null);
  throw recoveryGuidance(paths, "config.json is corrupt and neither the chain nor a backup bundle holds a readable copy", quarantined);
}
