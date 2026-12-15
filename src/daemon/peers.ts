/**
 * Peering for the daemon.
 *
 * Inbound: `startPeerServer` from `../transport/server.js` does the transport
 * handshake (token, chain, hello with both heads) and hands every established
 * socket to a `ReplicationSession` from `../sync/replicate.js`. The daemon does
 * not give it a port of its own: it mounts the peer upgrade on `/peer` of the
 * one HTTP server the app already talks to, so a machine exposes one port.
 *
 * Outbound: `PeerClient` from `../transport/client.js` keeps a link alive to
 * every joined peer, reconnecting with backoff, and its frames feed a second
 * replication session.
 *
 * Two handshakes, one wire: the transport already exchanged `haveSeq` during the
 * hello, and both ends refuse a second hello after that (the server calls it a
 * bad frame, the client closes the link). Replication's own hello therefore never
 * goes on the wire. Instead every connection is seeded locally:
 *
 * - an accepted peer's hello is delivered to the inbound session as-is, so the
 *   side that knows the other is behind sends the missing events;
 * - an outbound link is seeded with `haveSeq: 0` once it is connected, which
 *   makes it push its chain from seq 1. That covers the case where the listening
 *   side is behind, without asking it for a hello it is not allowed to answer.
 *
 * Pushing the chain again on every reconnect is deliberate: it converges after a
 * dropped link without tracking what the peer may have missed.
 */

import { PeerClient } from "../transport/client.js";
import type { Logger as WireLogger } from "../transport/logger.js";
import type { Frame as WireFrame } from "../transport/protocol.js";
import { startPeerServer, type Peer, type PeerServer } from "../transport/server.js";
import { CLOSE_CODES } from "../transport/protocol.js";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { ReplicationSession } from "../sync/replicate.js";
import type { ConflictReport, Frame, Logger, NodeStore, PeerTransport } from "../sync/types.js";

/** Path peers connect to on the app's port. Not a second listener. */
export const PEER_PATH = "/peer";

/** One upgrade for `/peer`, handed over by the HTTP server that owns the port. */
export type PeerUpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => void;

/** How often an outbound link is checked for "connected"; the client emits no event. */
const CONNECT_POLL_MS = 100;

const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

export interface PeerTarget {
  readonly host: string;
  readonly port: number;
  /** Remote node name, only for logs before the handshake names it. */
  readonly node?: string;
}

export type PeerAddress = string | PeerTarget;

export interface PeersOptions {
  /** The chain this node keeps; replication reads and appends through it. */
  readonly store: NodeStore;
  /** Shared chain token. Never logged. */
  readonly token: string;
  /**
   * Routes the inbound peer upgrade on an HTTP server the caller already runs.
   * The daemon passes `control.mountUpgrade`; a test may pass its own or omit it
   * and let the peer server listen on `port` instead.
   */
  readonly mount?: (handler: PeerUpgradeHandler) => () => void;
  /** Standalone listen address; only used when `mount` is absent. */
  readonly host?: string;
  /** Standalone port; 0 asks the kernel, read it back with `peerPort()`. */
  readonly port?: number;
  readonly logger?: Logger;
  /** Same-seq-different-id. The chain diverged; nothing is picked. */
  readonly onConflict?: (report: ConflictReport) => void;
  /** Protocol errors that are not about content (bad frame, wrong chain). */
  readonly onError?: (error: Error) => void;
  /** A link connected or went away; the app's Sync screen reads this live. */
  readonly onLinksChanged?: () => void;
  /** Who may sync: device credential, invite redemption, revocation. */
  readonly authorize?: (
    hello: { readonly node: string; readonly inviteId?: string; readonly inviteSecret?: string },
    presentedToken: string | null,
    source: string,
  ) => { readonly ok: true } | { readonly ok: false; readonly message: string };
  /** This device's pending invite proof, presented in hello until registered. */
  readonly invite?: { readonly id: string; readonly secret: string };
  /** Pre-invite shared token, tried once after an auth refusal (migration). */
  readonly fallbackToken?: string;
  /**
   * A node this device must never sync with again (revoked). Checked when
   * an outbound link connects, before it seeds: dialling a revoked device
   * and pushing the chain to it would hand the lost phone every event
   * written since its revocation, even though its own hello is refused.
   */
  readonly refusePeer?: (node: string) => boolean;
}

interface LinkHooks {
  send: (frame: Frame) => boolean;
  close: () => void;
}

/**
 * `PeerTransport` over one transport-level link. Frames arrive from the server
 * callback or the client's iterator instead of a socket of our own.
 */
class LinkTransport implements PeerTransport {
  private messageHandler: ((raw: string) => void) | undefined;
  private closeHandler: ((reason?: string) => void) | undefined;
  private closed = false;

  constructor(
    readonly label: string,
    private readonly logger: Logger,
    private readonly hooks: LinkHooks,
  ) {}

  get isClosed(): boolean {
    return this.closed;
  }

  send(frame: Frame): boolean {
    if (this.closed) return false;
    if (frame.t === "hello") {
      // See the file comment: a second hello is a protocol error at this layer,
      // and connection-level seeding already gave both sides the same answer.
      this.logger.debug("replication hello kept local; the transport handshake already exchanged heads", {
        peer: this.label,
      });
      // Kept local by design; replication may count it as delivered.
      return true;
    }
    const sent = this.hooks.send(frame);
    if (!sent) {
      this.logger.warn("frame not sent: the link to the peer is not writable", {
        peer: this.label,
        t: frame.t,
      });
    }
    return sent;
  }

  close(reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.hooks.close();
    this.logger.debug("link closed locally", { peer: this.label, reason: reason ?? "local" });
  }

  onMessage(handler: (raw: string) => void): void {
    this.messageHandler = handler;
  }

  onClose(handler: (reason?: string) => void): void {
    this.closeHandler = handler;
  }

  /** Feed one raw frame from the transport into replication. */
  deliver(raw: string): void {
    if (this.closed) return;
    this.messageHandler?.(raw);
  }

  /** The other side went away; tell replication once. */
  remoteClosed(reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closeHandler?.(reason);
  }
}

interface InboundLink {
  readonly node: string;
  readonly peer: Peer;
  readonly transport: LinkTransport;
  readonly session: ReplicationSession;
  /** Highest seq the peer has told us about (its hello, then its events). */
  remoteHead: number;
  /** Last time a frame arrived from this peer, epoch ms. */
  lastSeen: number;
}

interface OutboundLink {
  readonly endpoint: string;
  readonly label: string;
  /**
   * The node this link was created for, when the caller knew it (roster
   * seeding does). A disconnected link has no handshake name yet, and
   * `dropPeer` must still be able to cut it by node.
   */
  readonly targetNode: string | null;
  readonly client: PeerClient;
  readonly transport: LinkTransport;
  readonly session: ReplicationSession;
  readonly logger: Logger;
  readonly store: NodeStore;
  timer: NodeJS.Timeout | null;
  connected: boolean;
  /** Highest seq the peer has told us about. */
  remoteHead: number;
  /** Last time a frame arrived from the peer, epoch ms. */
  lastSeen: number;
}

interface PeersState {
  readonly store: NodeStore;
  readonly token: string;
  readonly logger: Logger;
  readonly server: PeerServer;
  readonly inbound: Map<string, InboundLink>;
  readonly outbound: Map<string, OutboundLink>;
  readonly port: number;
  /** Removes `/peer` from the caller's HTTP server again; null when standalone. */
  readonly unmount: (() => void) | null;
  readonly onConflict?: (report: ConflictReport) => void;
  readonly onError?: (error: Error) => void;
  readonly onLinksChanged?: () => void;
  readonly invite?: { readonly id: string; readonly secret: string };
  readonly fallbackToken?: string;
  readonly refusePeer?: (node: string) => boolean;
}

let state: PeersState | null = null;

/** Tell the daemon a link came or went, so the Sync screen can refresh. */
function notifyLinks(): void {
  state?.onLinksChanged?.();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toWireLogger(logger: Logger): WireLogger {
  return {
    log(level, message) {
      logger[level](message);
    },
  };
}

/** Wraps a session status so `peers()` only reports links that can still carry events. */
function isLive(session: ReplicationSession): boolean {
  return session.status !== "failed" && session.status !== "conflicted" && session.status !== "closed";
}

function endpointOf(target: PeerAddress): string {
  if (typeof target === "string") {
    const text = target.trim();
    if (text === "") throw new Error("peer address is empty");
    const withScheme = text.includes("://") ? text : `ws://${text}`;
    try {
      const url = new URL(withScheme);
      // An address without a path means "the peer endpoint on that machine's
      // one port"; an explicit path is taken as given.
      if (url.pathname === "" || url.pathname === "/") url.pathname = PEER_PATH;
      return url.toString();
    } catch {
      const base = withScheme.replace(/\/+$/, "");
      return base.endsWith(PEER_PATH) ? base : base + PEER_PATH;
    }
  }
  const host = target.host.trim();
  if (host === "") throw new Error("peer address has no host");
  if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65_535) {
    throw new Error(`peer address has no usable port: ${target.port}`);
  }
  return `ws://${host}:${target.port}${PEER_PATH}`;
}

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
}

/**
 * Starts peering. With `mount` the inbound upgrade is routed on the caller's
 * HTTP server (`/peer` of the daemon's one port); without it the peer server
 * listens on `host:port` itself, which is what a test uses. Outbound links are
 * added with `addPeer`. Throws when called twice; call `stopPeers()` first when
 * the chain changes.
 */
export async function startPeers(options: PeersOptions): Promise<void> {
  if (state !== null) {
    throw new Error("peers are already running on this node; call stopPeers() before starting them again");
  }
  if (options.token.trim() === "") throw new Error("peers need the chain token");

  const store = options.store;
  const logger = options.logger ?? silentLogger;
  const inbound = new Map<string, InboundLink>();
  const outbound = new Map<string, OutboundLink>();
  const onConflict = options.onConflict;
  const onError = options.onError;
  const linksChanged = (): void => notifyLinks();

  const server = await startPeerServer({
    node: store.nodeId,
    chain: store.chain,
    token: options.token,
    host: options.host,
    port: options.port ?? 0,
    // Mounted on the app's port by the daemon; standalone only in a test that
    // asks for a listener of its own.
    listen: options.mount === undefined,
    logger: toWireLogger(logger),
    // Device control is opt-in per link and only ever runs a command the chain
    // granted; without this the frame is logged and ignored.
    device: { store },
    ...(options.authorize === undefined ? {} : { authorize: options.authorize }),
    getHaveSeq: () => store.head(),
    onPeer(peer, hello) {
      // One link per peer. The same device dials every route in its invite, so
      // two sockets can carry the same node; the newest one wins and the older
      // one is told to stand by (a retryable close, not a rejection).
      for (const [id, existing] of inbound) {
        if (existing.node !== hello.node) continue;
        inbound.delete(id);
        logger.info("replacing duplicate peer link", { peer: hello.node, from: existing.peer.id, to: peer.id });
        existing.transport.remoteClosed("replaced by a newer link");
        existing.peer.close(CLOSE_CODES.duplicate, "already connected on a newer link");
      }
      const transport = new LinkTransport(`inbound:${peer.id}`, logger, {
        send: (frame: Frame) => peer.send(frame as WireFrame),
        close: () => peer.close(1000, "replication done"),
      });
      const session = new ReplicationSession({
        store,
        transport,
        logger,
        onConflict,
        onError: (error) => onError?.(error),
      });
      inbound.set(peer.id, {
        node: hello.node,
        peer,
        transport,
        session,
        remoteHead: hello.haveSeq,
        lastSeen: Date.now(),
      });
      logger.info("peer joined", { peer: hello.node, haveSeq: hello.haveSeq });
      notifyLinks();
      // The server consumed the wire hello; replication gets the same statement
      // locally so it can answer with the events the peer is missing.
      transport.deliver(JSON.stringify(hello));
    },
    onFrame(peer, frame) {
      const link = inbound.get(peer.id);
      if (link === undefined) return;
      link.lastSeen = Date.now();
      if (frame.t === "append") link.remoteHead = Math.max(link.remoteHead, frame.event.seq);
      if (frame.t === "events") {
        for (const event of frame.events) link.remoteHead = Math.max(link.remoteHead, event.seq);
      }
      link.transport.deliver(JSON.stringify(frame));
    },
    onPeerClose(peerId) {
      const link = inbound.get(peerId);
      if (link === undefined) return;
      inbound.delete(peerId);
      logger.info("peer left", { peer: link.node });
      notifyLinks();
      link.transport.remoteClosed("peer left");
    },
  });

  const unmount = options.mount === undefined ? null : options.mount(server.upgrade);

  state = {
    store,
    token: options.token,
    logger,
    server,
    inbound,
    outbound,
    port: server.port,
    unmount,
    onConflict: options.onConflict,
    onError: options.onError,
    onLinksChanged: options.onLinksChanged,
    ...(options.invite === undefined ? {} : { invite: options.invite }),
    ...(options.fallbackToken === undefined ? {} : { fallbackToken: options.fallbackToken }),
    ...(options.refusePeer === undefined ? {} : { refusePeer: options.refusePeer }),
  };
}

/**
 * Connects to a joined peer. Accepts `ws://host:port`, `host:port`, or
 * `{ host, port }`. Reconnecting happens inside `PeerClient`; calling this twice
 * for the same endpoint is a no-op.
 */
export function addPeer(target: PeerAddress): void {
  const current = state;
  if (current === null) throw new Error("cannot add a peer before startPeers()");

  const endpoint = endpointOf(target);
  if (current.outbound.has(endpoint)) return;

  const logger = current.logger;
  const client = new PeerClient({
    url: endpoint,
    token: current.token,
    chain: current.store.chain,
    node: current.store.nodeId,
    haveSeq: () => current.store.head(),
    logger: toWireLogger(logger),
    device: { store: current.store },
    ...(current.invite === undefined ? {} : { invite: current.invite }),
    ...(current.fallbackToken === undefined ? {} : { fallbackToken: current.fallbackToken }),
  });

  const transport = new LinkTransport(endpoint, logger, {
    send: (frame: Frame) => client.send(frame as WireFrame),
    close: () => {
      void client.close();
    },
  });

  const link: OutboundLink = {
    endpoint,
    label: hostOf(endpoint),
    targetNode: typeof target === "string" ? null : (target.node ?? null),
    client,
    transport,
    session: new ReplicationSession({
      store: current.store,
      transport,
      logger,
      onConflict: current.onConflict,
      onError: (error) => current.onError?.(error),
    }),
    logger,
    store: current.store,
    timer: null,
    connected: false,
    remoteHead: 0,
    lastSeen: 0,
  };

  current.outbound.set(endpoint, link);
  const timer = setInterval(() => watchOutbound(link), CONNECT_POLL_MS);
  timer.unref();
  link.timer = timer;
  void pumpOutbound(link);
}

/** Polls the one bit `PeerClient` does not raise an event for. */
function watchOutbound(link: OutboundLink): void {
  if (link.transport.isClosed) return;
  if (!link.client.connected) {
    if (link.connected) {
      link.connected = false;
      notifyLinks();
    }
    return;
  }
  if (link.connected) return;
  const peerNode = link.client.peerNode;
  if (peerNode !== null && (state?.refusePeer?.(peerNode) ?? false)) {
    // The device at the other end was revoked while this link was down
    // (or discovery found it again at a new address). Close for good
    // before seeding, so no chain events flow to it.
    link.logger.info("outbound link to a revoked device closed", { peer: peerNode });
    if (state !== null && state.outbound.get(link.endpoint) === link) {
      state.outbound.delete(link.endpoint);
    }
    if (link.timer !== null) clearInterval(link.timer);
    link.session.close("device revoked");
    void link.client.close();
    notifyLinks();
    return;
  }
  link.connected = true;
  link.lastSeen = Date.now();
  link.remoteHead = Math.max(link.remoteHead, link.client.peerHead ?? 0);
  seedOutbound(link);
  notifyLinks();
}

/**
 * Tells replication "the peer has nothing yet", which makes it send the chain
 * from seq 1. Used on every (re)connect; duplicates are dropped by the store.
 */
function seedOutbound(link: OutboundLink): void {
  const hello: Frame = {
    t: "hello",
    v: 1,
    chain: link.store.chain,
    node: link.client.peerNode ?? link.label,
    haveSeq: 0,
  };
  link.transport.deliver(JSON.stringify(hello));
  link.logger.info("outbound link seeded", { peer: link.label, head: link.store.head() });
}

async function pumpOutbound(link: OutboundLink): Promise<void> {
  try {
    for await (const frame of link.client.frames()) {
      if (link.transport.isClosed) break;
      link.lastSeen = Date.now();
      if (frame.t === "append") link.remoteHead = Math.max(link.remoteHead, frame.event.seq);
      if (frame.t === "events") {
        for (const event of frame.events) link.remoteHead = Math.max(link.remoteHead, event.seq);
      }
      link.transport.deliver(JSON.stringify(frame));
    }
  } catch (error) {
    link.logger.error("outbound peer link stopped", { peer: link.label, reason: messageOf(error) });
  } finally {
    link.transport.remoteClosed("outbound link closed");
  }
}

/**
 * Drop every link so each side says hello again: the sync self-test's move.
 * The inbound side closes the peer; the outbound side asks its client to
 * reconnect. Both reconnect automatically, with the backoff they already have.
 */
export function reconnectPeers(): number {
  const current = state;
  if (current === null) return 0;
  let count = 0;
  for (const link of current.inbound.values()) {
    link.peer.close(1012, "sync self-test");
    count += 1;
  }
  for (const link of current.outbound.values()) {
    if (link.client.reconnectNow()) count += 1;
  }
  return count;
}

/**
 * Cut every link to one node now: what a `node_revoke` means for a device
 * that is connected at the moment it is revoked. Outbound links are closed
 * for good (not reconnected); inbound sockets are closed with the reason.
 */
export function dropPeer(node: string): number {
  const current = state;
  if (current === null) return 0;
  let count = 0;
  for (const [id, link] of current.inbound) {
    if (link.node !== node) continue;
    current.inbound.delete(id);
    link.transport.remoteClosed("device revoked");
    link.peer.close(4402, "this device was revoked from the chain");
    count += 1;
  }
  for (const [endpoint, link] of current.outbound) {
    // A link that never connected has no handshake name; the node it was
    // seeded for is how it is cut. Without this, revoking a device that
    // is away left its outbound client redialling it for ever.
    if (link.client.peerNode !== node && link.targetNode !== node && link.label !== node) {
      continue;
    }
    current.outbound.delete(endpoint);
    if (link.timer !== null) clearInterval(link.timer);
    link.session.close("device revoked");
    void link.client.close();
    count += 1;
  }
  if (count > 0) notifyLinks();
  return count;
}

/**
 * Sends one device request to a peer over whichever live link reaches it.
 * The answer comes back as a `device_result` chain event (the receiver writes
 * it), so the caller correlates on the chain, not on this socket.
 */
export function sendDeviceRequest(
  targetNode: string,
  command: string,
  chain: string,
): { sent: boolean; via?: "inbound" | "outbound"; reason?: string } {
  const current = state;
  if (current === null) return { sent: false, reason: "peering is not running" };
  const frame = { t: "device_req", chain, node: targetNode, command } as WireFrame;
  for (const link of current.inbound.values()) {
    if (link.node !== targetNode) continue;
    if (link.peer.send(frame)) return { sent: true, via: "inbound" };
  }
  for (const link of current.outbound.values()) {
    if ((link.client.peerNode ?? link.label) !== targetNode) continue;
    if (link.client.send(frame)) return { sent: true, via: "outbound" };
  }
  return { sent: false, reason: "no live link to that device" };
}

/** One live-or-recent peer link, for the Sync screen. */
export interface PeerLinkStatus {
  readonly node: string;
  readonly endpoint: string;
  readonly direction: "inbound" | "outbound";
  readonly connected: boolean;
  /** The peer's head as last reported (hello or a received event). */
  readonly head: number | null;
  /** Epoch ms of the last frame from that peer, or null if none yet. */
  readonly lastSeen: number | null;
  readonly status: string;
}

/**
 * Every link this daemon holds, both directions, for the Sync screen. A peer in
 * this list twice means two routes to the same device: one live, one standby.
 */
export function peerLinks(): readonly PeerLinkStatus[] {
  const current = state;
  if (current === null) return [];
  const links: PeerLinkStatus[] = [];
  for (const link of current.inbound.values()) {
    links.push({
      node: link.node,
      endpoint: `inbound:${link.peer.id}`,
      direction: "inbound",
      connected: isLive(link.session),
      head: link.remoteHead,
      lastSeen: link.lastSeen,
      status: link.session.status,
    });
  }
  for (const link of current.outbound.values()) {
    links.push({
      node: link.client.peerNode ?? link.label,
      endpoint: link.endpoint,
      direction: "outbound",
      connected: link.connected && isLive(link.session),
      head: link.remoteHead > 0 ? link.remoteHead : link.client.peerHead,
      lastSeen: link.lastSeen > 0 ? link.lastSeen : null,
      status: link.session.status,
    });
  }
  return links.sort((a, b) => a.node.localeCompare(b.node) || a.endpoint.localeCompare(b.endpoint));
}

/** Node names of the peers that are connected and able to carry events. */
export function peers(): readonly string[] {
  const current = state;
  if (current === null) return [];

  const names = new Set<string>();
  for (const link of current.inbound.values()) {
    if (isLive(link.session) && link.node !== "") names.add(link.node);
  }
  for (const link of current.outbound.values()) {
    if (!link.client.connected || !isLive(link.session)) continue;
    const node = link.client.peerNode ?? link.label;
    if (node !== "") names.add(node);
  }
  return [...names].sort();
}

/** Port the server listens on; null when it is mounted on the app's port. */
export function peerPort(): number | null {
  const current = state;
  if (current === null) return null;
  return current.unmount === null ? current.port : null;
}

/** Closes every link and the listener. Safe to call when nothing is running. */
export async function stopPeers(): Promise<void> {
  const current = state;
  if (current === null) return;
  state = null;

  current.unmount?.();

  const outbound = [...current.outbound.values()];
  current.outbound.clear();
  for (const link of outbound) {
    if (link.timer !== null) clearInterval(link.timer);
    link.session.close("stopping");
    await link.client.close();
  }

  const inbound = [...current.inbound.values()];
  current.inbound.clear();
  for (const link of inbound) {
    link.transport.remoteClosed("stopping");
    link.session.close("stopping");
  }

  await current.server.close();
}
