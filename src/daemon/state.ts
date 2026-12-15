import os from "node:os";
import { readSessions } from "../chain/sessions.js";
import { nodesFromEvents } from "../chain/nodes.js";
import { grantsFromEvents } from "../sync/device-control.js";
import { Presence } from "../sync/presence.js";
import { advertiseHosts, resolvePeerBind, type PeerBind } from "./advertise.js";
import { HOST, PORT, type DaemonContext } from "./context.js";
import type { DaemonState } from "./control-protocol.js";
import { encodeJoinCode } from "./control-protocol.js";
import type { Identity } from "./identity.js";
import { peerLinks, peers as peerList } from "./peers.js";
import { testReport } from "./sync-test.js";

/**
 * Where the one port listens, phrased the way the invite and the announcement
 * understand it. The daemon binds every interface (`0.0.0.0`) unless the
 * operator narrowed it with `ROAN_HOST` (an address, or `lan` / `tailscale`).
 */
export function peerBind(): PeerBind {
  const choice = HOST.trim();
  if (choice === "lan" || choice === "tailscale") return resolvePeerBind(os.networkInterfaces(), { ROAN_PEER_BIND: choice });
  if (choice === "0.0.0.0" || choice === "::") return { kind: "lan" };
  if (choice === "127.0.0.1" || choice === "localhost" || choice === "::1") return { kind: "loopback" };
  return { kind: "address", address: choice };
}

/**
 * Every address on which another device can call this device, best first — and
 * never more than the bind exposes. A loopback-only daemon advertises nothing,
 * because a peer that dials it would hit its own machine: sync needs a wider
 * bind, and the invite says so by being absent.
 */
export function dialHosts(): string[] {
  return advertiseHosts(peerBind(), os.networkInterfaces());
}

/**
 * The daemon state builder: what the app sees when it asks, and the invite
 * another device pastes in. Both read the context, so nothing here is a copy
 * of the process state.
 */
export function createDaemonState(ctx: DaemonContext): {
  state: () => DaemonState;
  joinCode: (identity: Identity) => string | null;
  presenceNow: () => Presence | null;
} {
  /**
   * Who is alive in this chain. The local node never depends on a heartbeat:
   * while this process runs it is live, and its head is the chain on this disk.
   * A peer counts as live when it is connected right now or spoke within the
   * TTL, so an idle machine is not mistaken for a gone one.
   */
  let presence: Presence | null = null;
  const presenceNow = (): Presence | null => {
    const current = ctx.session;
    if (current === null) return null;
    if (presence === null || presence.self !== current.identity.nodeId || presence.chain !== current.identity.chainId) {
      presence = new Presence({
        self: { node: current.identity.nodeId, chain: current.identity.chainId },
      });
    }
    presence.seeSelf(current.store.head(current.identity.chainId));
    return presence;
  };

  /**
   * The code another device pastes in, or null when there is nothing to paste:
   * a loopback-only daemon has no address another machine can dial, and a code
   * without one is a lie that fails at the first handshake.
   */
  const joinCode = (identity: Identity): string | null => {
    const hosts = dialHosts();
    if (hosts.length === 0) return null;
    return encodeJoinCode({
      v: 2,
      chain: identity.chainId,
      token: identity.token,
      hosts,
      port: PORT,
      head: ctx.session?.store.head(identity.chainId) ?? 0,
    });
  };

  const state = (): DaemonState => {
    const connected = peerList();
    const who = presenceNow();
    const current = ctx.session;
    const self = current?.identity.nodeId ?? null;
    return {
      model: ctx.settings.model,
      provider: ctx.settings.provider,
      theme: ctx.settings.theme,
      onboarding: current === null,
      sessions:
        current === null
          ? []
          : readSessions(current.store.read(current.identity.chainId, 1, 10_000)).sessions.map((s) => ({
              id: s.id,
              title: s.title,
              messages: s.messages,
              ...(s.ephemeral ? { ephemeral: true } : {}),
              ...(s.branchOf !== undefined ? { branchOf: s.branchOf } : {}),
            })),
      archivedSessions:
        current === null
          ? []
          : readSessions(current.store.read(current.identity.chainId, 1, 10_000)).archived.map((s) => ({
              id: s.id,
              title: s.title,
              messages: s.messages,
            })),
      activeSession:
        current === null ? null : (readSessions(current.store.read(current.identity.chainId, 1, 10_000)).active?.id ?? null),
      chain: current?.identity.chainId ?? null,
      node: self,
      head: current ? current.store.head(current.identity.chainId) : 0,
      peers: connected,
      sync:
        current === null
          ? undefined
          : {
              targetHead: ctx.syncTargetHead,
              upToDate: ctx.syncTargetHead === null || current.store.head(current.identity.chainId) >= ctx.syncTargetHead,
              peers: peerLinks(),
              grants: [...grantsFromEvents(current.store.read(current.identity.chainId, 1, 100_000)).values()],
              ...(() => {
                const events = current.store.read(current.identity.chainId, 1, 100_000);
                const roster = nodesFromEvents(events).map((node) => node.node);
                const report = testReport(events, current.identity.nodeId, roster, peerLinks());
                return report === null ? {} : { test: report };
              })(),
            },
      nodes:
        current === null
          ? []
          : nodesFromEvents(current.store.read(current.identity.chainId, 1, 100_000)).map((n) => ({
              node: n.node,
              name: n.name,
              host: n.host,
              port: n.port,
              // This machine is live by definition; a peer that is connected
              // right now or spoke within the TTL is too. Nothing here makes
              // the local node depend on hearing from someone else.
              live: n.node === self || connected.includes(n.node) || (who?.isLive(n.node) ?? false),
            })),
      invite: current === null ? null : joinCode(current.identity),
    };
  };

  return { state, joinCode, presenceNow };
}
