import { createHash, randomUUID as uuid } from "node:crypto";
import { existsSync } from "node:fs";
import os from "node:os";
import type { EventStore } from "../chain/store.js";
import { foldNodeRoster } from "../chain/nodes.js";
import { applyEnvSnapshot } from "../env/apply.js";
import { packEnv } from "../env/pack.js";
import type { EnvSnapshot } from "../env/types.js";
import type { Event } from "../protocol/types.js";
import { advertiseHost } from "./advertise.js";
import { PORT, type DaemonContext } from "./context.js";
import { tailscaleHosts } from "./discovery.js";
import { loadSettings } from "./settings.js";
import { applyAutostartSetting } from "./login-item.js";
import { peerBind } from "./state.js";

/**
 * The agent travels with the chain.
 *
 * `~/.Roan` holds the part of Roan that is the same everywhere: AGENTS.md,
 * USER.md, MEMORY.md, config.json, `memory/`, `skills/` and `mcp/`. That is not
 * a place you fetch from — every device keeps its own copy on its own disk, and
 * the chain is how the copies stay equal.
 *
 * The rule is one-way per change: whoever edited last writes a snapshot event,
 * everyone else applies it. Applying is a local file write, so a device that is
 * offline keeps working and catches up when it can reach a peer.
 */
const CHAIN_EVENT = "env";

interface EnvEventData {
  readonly snapshot: EnvSnapshot;
}

function readSnapshot(event: Event): EnvSnapshot | null {
  const data = event.data;
  if (typeof data !== "object" || data === null) return null;
  const snapshot = (data as Partial<EnvEventData>).snapshot;
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const hash = (snapshot as { hash?: unknown }).hash;
  return typeof hash === "string" ? (snapshot as EnvSnapshot) : null;
}

/** The newest env snapshot in the chain, or null when nobody has published one. */
export function latestEnv(store: EventStore, chain: string): EnvSnapshot | null {
  // Newest env events only, however far back they sit: the old tail-200
  // window missed a snapshot buried under a long turn, and then this
  // device republished (or never adopted) instead of seeing it.
  const newest = store.readTypes(chain, [CHAIN_EVENT], { order: "desc", limit: 20 });
  for (const event of newest) {
    const snapshot = readSnapshot(event as Event);
    if (snapshot !== null) return snapshot;
  }
  return null;
}

export interface PublishOptions {
  readonly store: EventStore;
  readonly chain: string;
  readonly node: string;
  readonly home: string;
}

/**
 * Writes this device's env into the chain, but only when it actually changed.
 *
 * Comparing hashes matters: without it every start of every daemon appends a
 * snapshot, and the chain fills with identical copies of the same nine files.
 */
export async function publishEnv(
  options: PublishOptions,
): Promise<{ published: boolean; hash: string }> {
  const snapshot = await packEnv({
    home: options.home,
    chainId: options.chain,
    nodeId: options.node,
  });
  const current = latestEnv(options.store, options.chain);
  if (current !== null && current.hash === snapshot.hash) {
    return { published: false, hash: snapshot.hash };
  }
  options.store.append(options.chain, {
    // The id is the content, not the author: two devices that publish the same
    // env at the same moment then dedupe as duplicates instead of colliding on
    // a sequence number with two different ids.
    id: `env-${snapshot.hash}`,
    node: options.node,
    type: CHAIN_EVENT,
    data: { snapshot },
  });
  return { published: true, hash: snapshot.hash };
}

/** Applies an `env` event that just arrived from a peer or from the backfill. */
export async function adoptEnvEvent(event: Event, home: string): Promise<boolean> {
  if (event.type !== CHAIN_EVENT) return false;
  const snapshot = readSnapshot(event);
  if (snapshot === null) return false;
  const result = await adoptEnv(snapshot, home);
  return result.applied;
}

/** Applies a snapshot that arrived from anywhere — peer, backfill, or this device. */
export async function adoptEnv(
  snapshot: EnvSnapshot,
  home: string,
): Promise<{ applied: boolean; hash: string }> {
  if (!existsSync(home)) return { applied: false, hash: snapshot.hash };
  const result = await applyEnvSnapshot(snapshot, { home });
  return { applied: result.applied, hash: result.hash };
}

/**
 * The env loop around the publish/adopt functions above: keeps this device's
 * copy equal to the chain, announces the node, and reloads the settings when a
 * snapshot from a peer lands. It is a factory over the daemon context, so the
 * timers belong to this process and nowhere else.
 */
export interface EnvSync {
  /** Writes this node's announcement, once per address change. */
  announceNode: () => Promise<void>;
  /** Adopts a newer copy from a peer, then publishes this device's changes. */
  syncEnv: () => Promise<void>;
  /** Starts on boot or on create/join, then quietly every ten seconds. */
  startEnvLoop: () => Promise<void>;
}

export function createEnvSync(ctx: DaemonContext): EnvSync {
  /**
   * Tells the chain who this machine is: a name a person would say, and the
   * address a peer can dial. One event per change, so a moved address shows up
   * and a restart does not fill the chain with the same announcement.
   */
  const announceNode = async (): Promise<void> => {
    if (ctx.session === null) return;
    const current = ctx.session;
    const chain = current.identity.chainId;
    // One source of truth for "where can you call me": the same address the
    // invites carry. The tailscale scan stays for the discovery list; the
    // announcement uses the dialable host, tailnet first.
    const bind = peerBind();
    let host = advertiseHost(bind, os.networkInterfaces());
    if (host.length === 0 && bind.kind !== "loopback") {
      // A loopback-only daemon has no address a peer could dial, and naming the
      // tailnet address anyway would be a route to a door that is not there.
      const found = await tailscaleHosts().catch(() => ({ self: null, hosts: [] as string[] }));
      host = found.self ?? "";
    }
    const data = { node: current.identity.nodeId, name: os.hostname(), host, port: PORT };
    const id = `node-${createHash("sha256").update(JSON.stringify(data)).digest("hex")}`;
    const announced = current.store.hasEvent(chain, id);
    const events = current.store.readTypes(chain, ["node", "node_remove", "node_revoke"]);
    // A revoked device does not announce itself back: revocation is final
    // for this node id, unlike the ghost tombstone below.
    if (foldNodeRoster(events).revoked.has(data.node)) return;
    // A restart must not fill the chain with the same announcement again, but a
    // removal must not outlive a live device either: when this node is
    // tombstoned the same fact is written once more under a fresh event id, and
    // the fold takes the newest statement. That is how a device that was removed
    // while it was away comes back the moment it runs (and connects) again.
    if (announced && !foldNodeRoster(events).removed.has(data.node)) return;
    const event = current.store.append(chain, {
      id: announced ? uuid() : id,
      node: current.identity.nodeId,
      type: "node",
      data,
    });
    ctx.control?.broadcast({ t: "append", event });
    ctx.control?.sendState();
    ctx.log(
      `node: announced ${data.name}${host.length > 0 ? " at " + host : " without an address"}` +
        (announced ? " (back in the chain)" : ""),
    );
  };

  /**
   * Keeps this device's copy equal to the chain: adopt what is newer, publish
   * what changed here. Runs on start and then quietly on a timer, so editing a
   * skill is enough — no command, no restart.
   */
  const syncEnv = async (): Promise<void> => {
    if (ctx.session === null) return;
    const current = ctx.session;
    const chain = current.identity.chainId;
    const known = latestEnv(current.store, chain);
    // A snapshot this device wrote itself is older than what is on its disk by
    // definition: adopting it would delete the edit that made it stale. Only a
    // peer's snapshot is allowed to overwrite what is here.
    if (known !== null && known.nodeId !== current.identity.nodeId) {
      const result = await adoptEnv(known, ctx.paths.home);
      if (result.applied) {
        ctx.log("env: adopted the chain's copy");
        // `config.json` arrived with the chain, so the provider, the model and
        // the key it carries have to work from now on — not after a restart.
        ctx.settings = await loadSettings(ctx.paths);
        ctx.log("env: settings reloaded from the chain");
        // A switch changed on another device holds here too (rule 9): the
        // login entry follows it without waiting for a restart.
        void applyAutostartSetting(ctx.settings, ctx.log);
      }
    }
    await announceNode().catch((error: unknown) => ctx.log("node: " + String(error)));
    const result = await publishEnv({
      store: current.store,
      chain,
      node: current.identity.nodeId,
      home: ctx.paths.home,
    });
    if (result.published) ctx.log("env: published " + result.hash.slice(0, 12));
  };

  // Started on boot when there is already a chain, and again the moment one is
  // created or joined — a fresh install must not wait for a restart to sync.
  let envTimer: NodeJS.Timeout | null = null;
  const startEnvLoop = async (): Promise<void> => {
    if (ctx.session === null) return;
    await syncEnv().catch((error: unknown) => ctx.log("env: " + String(error)));
    if (envTimer !== null) return;
    envTimer = setInterval(() => {
      void syncEnv().catch((error: unknown) => ctx.log("env: " + String(error)));
    }, 10_000);
    envTimer.unref();
  };

  return { announceNode, syncEnv, startEnvLoop };
}
