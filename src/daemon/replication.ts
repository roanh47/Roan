import type { Presence } from "../sync/presence.js";
import type { Logger } from "../sync/types.js";
import { foldDeviceAccess } from "../chain/invites.js";
import { nodesFromEvents } from "../chain/nodes.js";
import type { Event } from "../protocol/types.js";
import { HOST, PORT, type DaemonContext } from "./context.js";
import { startDiscovery } from "./discovery.js";
import { addPeer, dropPeer, PEER_PATH, startPeers } from "./peers.js";
import { ensureOwnCredential } from "./device-credential.js";
import { saveIdentity } from "./identity.js";
import type { InviteService } from "./invites.js";
import { ChainNodeStore } from "./peer-store.js";
import { serveDelegation, type RelayOptions } from "./relay.js";
import type { WorkspaceSync } from "./workspace-sync.js";

/** What the replication loop needs from the parts of the daemon that own it. */
export interface ReplicationDeps {
  /** Presence bookkeeping shared with the state builder. */
  presenceNow: () => Presence | null;
  /** Announces this node again when a peer's tombstone names it. */
  announceNode: () => Promise<void>;
  /** File events a peer appended are written out here. */
  workspace: WorkspaceSync;
  /** The relay needs the chain and the turn's tool list; null before a chain. */
  relayOptions: () => RelayOptions | null;
  /** Who may sync, and invite redemption, decided against the chain. */
  invites: InviteService;
}

/** The peer link and its device-answer waits. */
export interface Replication {
  /** Opens the peer link for the chain. Runs once per process. */
  startReplication: () => Promise<void>;
  /** Waits for one `device_result` event from the target device. */
  waitDeviceResult: (node: string, command: string, timeoutMs: number) => Promise<string>;
  /** Stops the discovery scan on shutdown. */
  stopDiscovery: () => void;
}

/**
 * The peer side of the daemon: one listener mounted on the control server's
 * port, the replicated-event handler, Tailscale discovery and the waits for
 * device answers that arrive on the chain.
 */
export function createReplication(ctx: DaemonContext, deps: ReplicationDeps): Replication {
  /** Discovery belongs to the process, not to a session: it has to stop on shutdown. */
  let discoveryStop: (() => void) | null = null;
  let replicating = false;
  /** Device answers that arrived from the chain, keyed by node and command. */
  const pendingDeviceResults = new Map<string, (output: string) => void>();

  const peerLogger: Logger = {
    debug: () => undefined,
    info: (message, meta) => ctx.log("peer: " + message + (meta === undefined ? "" : " " + JSON.stringify(meta))),
    warn: (message, meta) => ctx.log("peer: " + message + (meta === undefined ? "" : " " + JSON.stringify(meta))),
    error: (message, meta) => ctx.log("peer: " + message + (meta === undefined ? "" : " " + JSON.stringify(meta))),
  };

  /**
   * After a restart the invite is gone: the process only knows the chain's own
   * node announcements. Dial the announced address of every other node, or a
   * restarted device would sit on a stale copy forever. The reconnect loop
   * already backs off, so a machine that is off is retried without spinning.
   */
  const seedPeersFromRoster = (): void => {
    if (ctx.session === null) return;
    const current = ctx.session;
    let roster;
    try {
      // node_revoke must be in the fold, or a restarted device dials the
      // revoked phone from its old announcement and pushes it the chain.
      roster = nodesFromEvents(
        current.store.readTypes(current.identity.chainId, ["node", "node_remove", "node_revoke"]),
      );
    } catch {
      return;
    }
    for (const node of roster) {
      if (node.node === current.identity.nodeId) continue;
      const host = node.host.trim();
      if (host.length === 0) continue;
      // A loopback address is this machine, not a peer that means anything.
      if (host === "localhost" || host === "127.0.0.1" || host === "::1") continue;
      const port = node.port > 0 ? node.port : PORT;
      try {
        addPeer({ host, port, node: node.node });
      } catch {
        // Peering is not running yet; the next session start tries again.
      }
    }
  };

  /**
   * Opens the peer link for the chain in the context's session. Runs once per
   * process: the replication layer keeps a single listener, and starting it
   * twice would mean two servers on the same port.
   */
  const startReplication = async (): Promise<void> => {
    if (ctx.session === null || replicating) return;
    // Migrate a shared-token identity to its own secret before any peer
    // checks it; a joiner that has not redeemed yet writes nothing here.
    try {
      const ensured = ensureOwnCredential(ctx.session.store, ctx.session.identity);
      if (ensured.changed) {
        await saveIdentity(ctx.paths, ensured.identity);
        ctx.session = { identity: ensured.identity, store: ctx.session.store };
        ctx.log("node: registered this device's own credential");
      }
    } catch (error) {
      ctx.log("node: credential registration failed: " + String(error));
    }
    const node = new ChainNodeStore(ctx.session.store, ctx.session.identity.nodeId, ctx.session.identity.chainId, ctx.log);
    // A tool request that another device addressed to us arrives as a replicated
    // event; it is carried out here, on this machine, and answered in the chain.
    node.watchApplied((event) => {
      // A peer that just appended is alive, and its event says how far it is.
      deps.presenceNow()?.seeEvent(event);
      // Everything a peer appends is as real here as on the device that wrote
      // it: the app windows on this machine see the message live, and session
      // metadata (a new conversation, a rename) also refreshes the drawer.
      const chainEvent = event as unknown as Event;
      ctx.control?.broadcast({ t: "append", event: chainEvent });
      if (
        chainEvent.type === "session" ||
        chainEvent.type === "session_title" ||
        chainEvent.type === "node" ||
        chainEvent.type === "node_remove" ||
        chainEvent.type === "node_revoke" ||
        chainEvent.type === "invite_create" ||
        chainEvent.type === "invite_revoke" ||
        chainEvent.type === "invite_redeem" ||
        chainEvent.type === "probe"
      ) {
        ctx.control?.sendState();
      }
      if (chainEvent.type === "node_revoke") {
        // Revocation is effective the moment it lands here: cut the live
        // links, and authorize() refuses every later hello from that node.
        const target = (chainEvent.data as { node?: unknown } | null)?.node;
        if (typeof target === "string") {
          dropPeer(target);
          if (target === ctx.session?.identity.nodeId) {
            ctx.log("node: this device was revoked from the chain; peers will refuse sync");
          }
        }
      }
      if (chainEvent.type === "node_remove") {
        // A tombstone is a statement about a device that stopped answering. If
        // it names this device, then this device is answering right now, so it
        // announces itself again: a live device is not a ghost. That is also
        // how a machine that was removed while it was away comes back the
        // moment it connects and catches up.
        const target = (chainEvent.data as { node?: unknown } | null)?.node;
        if (typeof target === "string" && target === ctx.session?.identity.nodeId) {
          void deps.announceNode().catch((error: unknown) => ctx.log("node: " + String(error)));
        }
      }
      if (chainEvent.type === "device_result") {
        const payload = chainEvent.data as { node?: unknown; command?: unknown; accepted?: unknown; output?: unknown; reason?: unknown } | null;
        const node = typeof payload?.node === "string" ? payload.node : "";
        const command = typeof payload?.command === "string" ? payload.command : "";
        const resolve = pendingDeviceResults.get(`${node}|${command}`);
        if (resolve !== undefined) {
          resolve(
            payload?.accepted === true
              ? typeof payload.output === "string"
                ? payload.output
                : ""
              : `refused: ${typeof payload?.reason === "string" ? payload.reason : "no reason given"}`,
          );
        }
      }
      if (event.type === "blob") {
        deps.workspace.addBlob(chainEvent);
        return;
      }
      if (event.type === "workspace") {
        deps.workspace.applyEvent(chainEvent);
      }
      const relayNow = deps.relayOptions();
      if (relayNow === null) return;
      void serveDelegation(relayNow, event as unknown as Event).catch((error: unknown) => ctx.log("relay: " + String(error)));
    });
    const identity = ctx.session.identity;
    await startPeers({
      store: node,
      authorize: (hello, presentedToken, source) =>
        deps.invites.authorize(hello, presentedToken, source),
      // The outbound twin of authorize: never push the chain to a device
      // the chain has revoked, whoever dialled whom.
      refusePeer: (node) => {
        if (ctx.session === null) return false;
        const events = ctx.session.store.readTypes(ctx.session.identity.chainId, ["node_revoke"]);
        return foldDeviceAccess(events as never).revokedAtSeq.has(node);
      },
      ...(identity.inviteId !== undefined && identity.inviteSecret !== undefined
        ? { invite: { id: identity.inviteId, secret: identity.inviteSecret } }
        : {}),
      ...(identity.legacyToken === undefined ? {} : { fallbackToken: identity.legacyToken }),
      token: ctx.session.identity.token,
      logger: peerLogger,
      onError: (error) => ctx.log("peer error: " + error.message),
      // Peers ride the same port as the app: `/peer` on the control server,
      // no second listener.
      mount: (handler) => ctx.control?.mountUpgrade(PEER_PATH, handler) ?? (() => undefined),
    });
    replicating = true;
    ctx.log("peer: mounted on " + HOST + ":" + String(PORT) + PEER_PATH);
    // Every machine finds the other via Tailscale. That way nobody has to paste
    // a code and the cluster comes back after a restart or a new IP too.
    if (process.env["ROAN_DISCOVERY"] !== "off" && discoveryStop === null) {
      discoveryStop = startDiscovery({
        port: PORT,
        logger: peerLogger,
        onCandidate: (host) => {
          try {
            addPeer(`${host}:${String(PORT)}`);
          } catch (error: unknown) {
            ctx.log("discovery: could not add peer: " + String(error));
          }
        },
      });
    }
    seedPeersFromRoster();
  };

  /**
   * Waits for one `device_result` event from the target device. The request
   * itself went out over a socket; the answer comes back on the chain, so this
   * resolves even if the link that carried the ask dropped.
   */
  const waitDeviceResult = (node: string, command: string, timeoutMs: number): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      const key = `${node}|${command}`;
      const finish = (output: string): void => {
        pendingDeviceResults.delete(key);
        clearTimeout(timer);
        resolve(output);
      };
      const timer = setTimeout(() => {
        pendingDeviceResults.delete(key);
        reject(new Error(`device ${node} did not answer "${command}" within ${String(Math.round(timeoutMs / 1000))}s`));
      }, timeoutMs);
      timer.unref?.();
      pendingDeviceResults.set(key, finish);
    });

  return {
    startReplication,
    waitDeviceResult,
    stopDiscovery: () => {
      discoveryStop?.();
      discoveryStop = null;
    },
  };
}
