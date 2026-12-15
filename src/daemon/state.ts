import os from "node:os";
import { readSessions } from "../chain/sessions.js";
import { readAllEvents, type Event } from "../chain/store.js";
import { foldNodeRoster } from "../chain/nodes.js";
import { foldDeviceAccess } from "../chain/invites.js";
import { grantsFromEvents } from "../sync/device-control.js";
import { Presence } from "../sync/presence.js";
import { advertiseHosts, resolvePeerBind, type PeerBind } from "./advertise.js";
import { HOST, PORT, type DaemonContext } from "./context.js";
import type { DaemonState } from "./control-protocol.js";
import { modelConfigured } from "./settings.js";
import type { InviteService } from "./invites.js";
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
export function createDaemonState(
  ctx: DaemonContext,
  invites?: InviteService,
): {
  state: () => DaemonState;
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
   * The chain as last read, keyed by (chain, head). Events are immutable
   * and append-only, so the same head is the same chain: a state frame
   * that follows no append reuses the parse instead of re-reading and
   * re-parsing every event. Before this, one state() read the chain six
   * times (sessions x3, grants, sync test, nodes), each silently capped
   * at 10_000 events — so past that, new sessions and nodes vanished from
   * the app and every state frame cost six full scans.
   */
  let cached: { chain: string; head: number; events: Event[] } | null = null;
  const chainEvents = (): Event[] => {
    const current = ctx.session;
    if (current === null) return [];
    const chain = current.identity.chainId;
    const head = current.store.head(chain);
    if (cached !== null && cached.chain === chain && cached.head === head) return cached.events;
    const events = readAllEvents(current.store, chain);
    cached = { chain, head, events };
    return events;
  };

  const state = (): DaemonState => {
    const connected = peerList();
    const who = presenceNow();
    const current = ctx.session;
    const self = current?.identity.nodeId ?? null;
    const events = chainEvents();
    const index = current === null ? null : readSessions(events);
    const head = current ? current.store.head(current.identity.chainId) : 0;
    const folded = foldNodeRoster(events);
    const roster = current === null ? [] : folded.visible;
    const access = foldDeviceAccess(events);
    const links = peerLinks();
    const lastSeenByNode = new Map<string, number>();
    for (const link of links) {
      if (link.lastSeen === null) continue;
      lastSeenByNode.set(link.node, Math.max(lastSeenByNode.get(link.node) ?? 0, link.lastSeen));
    }
    const nameByNode = new Map(roster.map((n) => [n.node, n.name]));
    for (const event of events) {
      if (event.type !== "node") continue;
      const data = event.data as { node?: unknown; name?: unknown } | null;
      if (typeof data?.node === "string" && typeof data.name === "string") {
        nameByNode.set(data.node, data.name);
      }
    }
    const outstanding = invites?.current() ?? null;
    const report =
      current === null
        ? null
        : testReport(events, current.identity.nodeId, roster.map((node) => node.node), peerLinks());
    return {
      model: ctx.settings.model,
      provider: ctx.settings.provider,
      modelConfigured: modelConfigured(ctx.settings),
      setupGuideDismissed: ctx.settings.setupGuideDismissed,
      theme: ctx.settings.theme,
      fontSize: ctx.settings.fontSize,
      accent: ctx.settings.accent,
      permissionMode: ctx.settings.permissionMode,
      keybindings: ctx.settings.keybindings,
      onboarding: current === null,
      sessions:
        index === null
          ? []
          : index.sessions.map((s) => ({
              id: s.id,
              title: s.title,
              messages: s.messages,
              ...(s.ephemeral ? { ephemeral: true } : {}),
              ...(s.pinned ? { pinned: true } : {}),
              ...(s.branchOf !== undefined ? { branchOf: s.branchOf } : {}),
            })),
      archivedSessions:
        index === null
          ? []
          : index.archived.map((s) => ({
              id: s.id,
              title: s.title,
              messages: s.messages,
            })),
      activeSession: index?.active?.id ?? null,
      chain: current?.identity.chainId ?? null,
      node: self,
      head,
      peers: connected,
      sync:
        current === null
          ? undefined
          : {
              targetHead: ctx.syncTargetHead,
              upToDate: ctx.syncTargetHead === null || head >= ctx.syncTargetHead,
              peers: links,
              grants: [...grantsFromEvents(events).values()],
              ...(report === null ? {} : { test: report }),
            },
      nodes: roster.map((n) => ({
        node: n.node,
        name: n.name,
        host: n.host,
        port: n.port,
        // This machine is live by definition; a peer that is connected
        // right now or spoke within the TTL is too. Nothing here makes
        // the local node depend on hearing from someone else.
        live: n.node === self || connected.includes(n.node) || (who?.isLive(n.node) ?? false),
        lastSeen: n.node === self ? Date.now() : (lastSeenByNode.get(n.node) ?? n.updatedAt ?? null),
      })),
      revokedNodes: [...folded.revoked].map((node) => ({
        node,
        name: nameByNode.get(node) ?? node,
      })),
      selfRevoked: self !== null && access.revokedAtSeq.has(self),
      invite: current === null ? null : (outstanding?.code ?? null),
      inviteExpiresAt: outstanding?.expiresAt ?? null,
      invites: invites?.list() ?? [],
    };
  };

  return { state, presenceNow };
}
