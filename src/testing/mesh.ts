/**
 * In-process multi-node simulation harness.
 *
 * N simulated devices, each with its own on-disk `EventStore`, its own
 * workspace directory and the daemon's real `ChainNodeStore` adapter, linked
 * pairwise by queued in-memory transports that feed real `replicate()`
 * sessions. The applied-event hook mirrors `src/daemon/replication.ts`: blob
 * chunks go to a `BlobSlate`, workspace events are written out, and a
 * delegation addressed to this node is served by the real relay.
 *
 * Links can be cut and re-made, which is how a partition and its heal are
 * simulated: unlinking closes both sessions (the way a dropped socket does),
 * relinking starts fresh sessions that hello again, exactly like a reconnect.
 * A link can also be given an event budget, so a catch-up dies mid-backfill
 * deterministically instead of racing a fast loopback.
 *
 * Honest limits: this is not Tailscale, not real sockets and not the daemon
 * process. It proves chain, replication, relay and blob behaviour across
 * several nodes; it says nothing about discovery, NAT, the peer handshake on
 * a real wire, or two daemons racing on one machine. Those have their own
 * tests (`tests/integration/two-daemons.test.ts`, the transport suites).
 */

import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EventStore, type Event as ChainEvent, type EventType } from "../chain/store.js";
import { decodeJoinCode, encodeJoinCode } from "../daemon/control-protocol.js";
import { ChainNodeStore } from "../daemon/peer-store.js";
import { callNode, serveDelegation, type RelayOptions } from "../daemon/relay.js";
import { tokenMatches } from "../transport/peer-connection.js";
import type { Event as ProtocolEvent } from "../protocol/types.js";
import { replicate, type ReplicationSession } from "../sync/replicate.js";
import { sameEvents } from "../sync/order.js";
import type {
  ConflictReport,
  Frame,
  Logger,
  PeerTransport,
} from "../sync/types.js";
import { allTools } from "../tools.js";
import { BlobSlate } from "../workspace/blob.js";
import { applyWorkspaceEvent } from "../workspace/sync.js";

/** The one chain every simulated mesh shares. */
export const SIM_CHAIN = "sim-chain";
/** Legacy shared-token fixture for the peer-server token-rotation test. */
export const SIM_TOKEN = "sim-token";

const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

const SETTLE_TIMEOUT_MS = 20_000;

interface QueuedFrame {
  readonly link: SimLink;
  readonly to: LinkEnd;
  readonly raw: string;
  /** Events this frame carries, for the mid-catch-up cut budget. */
  readonly events: number;
}

class LinkEnd implements PeerTransport {
  readonly label: string;
  closed = false;
  private messageHandler: ((raw: string) => void) | undefined;
  private closeHandler: ((reason?: string) => void) | undefined;

  constructor(
    label: string,
    private readonly link: SimLink,
    readonly owner: SimNode,
  ) {
    this.label = label;
  }

  send(frame: Frame): boolean {
    if (this.closed || this.link.closed) return false;
    const events =
      frame.t === "events" ? frame.events.length : frame.t === "append" ? 1 : 0;
    this.link.mesh.enqueue({
      link: this.link,
      to: this.link.other(this),
      raw: JSON.stringify(frame),
      events,
    });
    return true;
  }

  close(reason?: string): void {
    this.link.close(reason);
  }

  onMessage(handler: (raw: string) => void): void {
    this.messageHandler = handler;
  }

  onClose(handler: (reason?: string) => void): void {
    this.closeHandler = handler;
  }

  deliver(raw: string): void {
    if (this.closed) return;
    this.messageHandler?.(raw);
  }

  notifyClosed(reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closeHandler?.(reason);
  }
}

interface LinkOptions {
  /** Close the link once this many events have been delivered to `cutAt`. */
  readonly cutAfterEvents?: number;
  /** Which side the budget counts; defaults to the second node named. */
  readonly cutAt?: string;
}

class SimLink {
  closed = false;
  readonly ends: readonly [LinkEnd, LinkEnd];
  readonly sessions: ReplicationSession[] = [];
  private deliveredToCutSide = 0;

  constructor(
    readonly mesh: Mesh,
    readonly a: SimNode,
    readonly b: SimNode,
    private readonly options: LinkOptions,
  ) {
    this.ends = [
      new LinkEnd(`${a.name}->${b.name}`, this, a),
      new LinkEnd(`${b.name}->${a.name}`, this, b),
    ];
  }

  other(end: LinkEnd): LinkEnd {
    return end === this.ends[0] ? this.ends[1] : this.ends[0];
  }

  start(): void {
    for (const end of this.ends) {
      this.sessions.push(
        replicate({
          store: end.owner.chainStore,
          transport: end,
          logger: silentLogger,
          onConflict: (report) => end.owner.conflicts.push(report),
          onError: (error) => end.owner.errors.push(error),
        }),
      );
    }
  }

  /** True when the budget says this delivery is the link's last. */
  budgetSpent(frame: QueuedFrame): boolean {
    const budget = this.options.cutAfterEvents;
    if (budget === undefined) return false;
    const cutSide = this.options.cutAt ?? this.b.name;
    if (frame.to.owner.name !== cutSide) return false;
    this.deliveredToCutSide += frame.events;
    return this.deliveredToCutSide >= budget;
  }

  close(reason = "link cut"): void {
    if (this.closed) return;
    this.closed = true;
    for (const session of this.sessions) session.close(reason);
    for (const end of this.ends) end.notifyClosed(reason);
    this.mesh.forgetLink(this);
  }
}

export interface AppendOptions {
  readonly id?: string;
  readonly ts?: number;
  /** Extra envelope fields a newer build might write; preserved or lost. */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** One simulated device: a store, a workspace and its relay identity. */
export class SimNode {
  readonly conflicts: ConflictReport[] = [];
  readonly errors: Error[] = [];
  readonly slate = new BlobSlate();
  /** Workspace applies still in flight; `Mesh.settle` waits for these. */
  readonly pendingApplies = new Set<Promise<unknown>>();
  private counter = 0;

  constructor(
    readonly name: string,
    readonly dir: string,
    readonly workspace: string,
    readonly store: EventStore,
    readonly chainStore: ChainNodeStore,
    private readonly mesh: Mesh,
  ) {}

  get id(): string {
    return this.name;
  }

  head(): number {
    return this.store.head(SIM_CHAIN);
  }

  events(): ChainEvent[] {
    return this.store.read(SIM_CHAIN, 1, 100_000);
  }

  ids(): string[] {
    return this.events().map((event) => event.id);
  }

  /** A local append, the way this device's own daemon writes. */
  append(type: EventType | string, data: unknown, options: AppendOptions = {}): ChainEvent {
    this.counter += 1;
    const event = {
      id: options.id ?? `${this.name}-${String(this.counter)}-${randomUUID().slice(0, 8)}`,
      node: this.id,
      ts: options.ts ?? this.mesh.nextTs(),
      type: type as EventType,
      data,
      ...(options.extra ?? {}),
    };
    return this.store.append(SIM_CHAIN, event);
  }

  /**
   * One simulated turn where the user typed: the message and the assistant's
   * answer land as chain events from this node, one writer for the turn.
   * The model is stubbed by the caller naming the reply; no provider runs.
   */
  turn(text: string, reply: string): void {
    this.append("message", { session: "sim", text });
    this.append("assistant", { session: "sim", text: reply });
  }

  /** Announces this device in the roster, as the daemon does on join/boot. */
  announce(): ChainEvent {
    return this.append("node", {
      node: this.id,
      name: this.name,
      host: `sim-${this.name}`,
      port: 7777,
    });
  }

  relayOptions(): RelayOptions {
    return {
      store: this.store,
      chain: SIM_CHAIN,
      node: this.id,
      tools: allTools(),
      cwd: this.workspace,
      timeoutMs: 15_000,
      meshPeers: () => this.mesh.peersOf(this.name),
    };
  }

  /** Asks another node to run one tool, over the chain, through the mesh. */
  callTool(target: string, tool: string, args: Record<string, unknown>): Promise<string> {
    return callNode(this.relayOptions(), target, tool, args);
  }

  /** The applied-event hook, mirroring the daemon's replication wiring. */
  onApplied(event: ChainEvent): void {
    const protocolEvent = event as unknown as ProtocolEvent;
    if (event.type === "blob") {
      this.slate.add(protocolEvent);
      return;
    }
    if (event.type === "workspace") {
      const applied = applyWorkspaceEvent(this.workspace, protocolEvent, this.slate).catch(
        (error: unknown) => {
          this.errors.push(error instanceof Error ? error : new Error(String(error)));
        },
      );
      this.pendingApplies.add(applied);
      void applied.finally(() => this.pendingApplies.delete(applied));
    }
    void serveDelegation(this.relayOptions(), protocolEvent).catch((error: unknown) => {
      this.errors.push(error instanceof Error ? error : new Error(String(error)));
    });
  }
}

/** A set of simulated devices and the links between them. */
export class Mesh {
  private readonly nodesByName = new Map<string, SimNode>();
  private readonly links = new Map<string, SimLink>();
  /** Outstanding simulated invites: id -> secret. Single-use, like the real flow. */
  private readonly invites = new Map<string, string>();
  private readonly queue: QueuedFrame[] = [];
  private pumping = false;
  private tsCounter = 0;
  private closed = false;

  private constructor(private readonly root: string) {}

  static async create(names: readonly string[]): Promise<Mesh> {
    const root = await mkdtemp(join(tmpdir(), "roan-mesh-"));
    const mesh = new Mesh(root);
    for (const name of names) {
      const dir = join(root, name);
      const workspace = join(dir, "workspace");
      await mkdir(workspace, { recursive: true });
      const store = EventStore.open(join(dir, "chain.db"));
      const chainStore = new ChainNodeStore(store, name, SIM_CHAIN);
      const node = new SimNode(name, dir, workspace, store, chainStore, mesh);
      chainStore.watchApplied((event) => node.onApplied(event as unknown as ChainEvent));
      mesh.nodesByName.set(name, node);
    }
    return mesh;
  }

  get nodes(): SimNode[] {
    return [...this.nodesByName.values()];
  }

  node(name: string): SimNode {
    const node = this.nodesByName.get(name);
    if (node === undefined) throw new Error(`no simulated node called ${name}`);
    return node;
  }

  /** A logical clock, so branch ordering in a test is deterministic. */
  nextTs(): number {
    this.tsCounter += 1;
    return 1_700_000_000_000 + this.tsCounter;
  }

  private linkKey(a: string, b: string): string {
    return [a, b].sort().join("|");
  }

  isLinked(a: string, b: string): boolean {
    return this.links.has(this.linkKey(a, b));
  }

  peersOf(name: string): string[] {
    const peers: string[] = [];
    for (const link of this.links.values()) {
      if (link.a.name === name) peers.push(link.b.name);
      if (link.b.name === name) peers.push(link.a.name);
    }
    return peers.sort();
  }

  /** Opens a link; both sides hello and catch up, like a fresh connection. */
  link(a: string, b: string, options: LinkOptions = {}): void {
    if (a === b) throw new Error(`node ${a} cannot link to itself`);
    const key = this.linkKey(a, b);
    if (this.links.has(key)) return;
    const link = new SimLink(this, this.node(a), this.node(b), options);
    this.links.set(key, link);
    link.start();
  }

  /** Cuts a link the way a dropped socket does: sessions close, queue drops. */
  unlink(a: string, b: string): void {
    this.links.get(this.linkKey(a, b))?.close("partition");
  }

  /** Links every pair among `names` (default: the whole mesh). */
  linkAll(names?: readonly string[]): void {
    const list = names ?? this.nodes.map((node) => node.name);
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];
        if (a !== undefined && b !== undefined) this.link(a, b);
      }
    }
  }

  /** Splits the mesh: links inside each group stay, links across are cut. */
  partition(groups: readonly (readonly string[])[]): void {
    const groupOf = new Map<string, number>();
    groups.forEach((group, index) => {
      for (const name of group) groupOf.set(name, index);
    });
    for (const link of [...this.links.values()]) {
      if (groupOf.get(link.a.name) !== groupOf.get(link.b.name)) {
        link.close("partition");
      }
    }
  }

  /** Re-links every pair: the partition heals and everyone hellos again. */
  heal(): void {
    this.linkAll();
  }

  /** The invite code `from` would show: v3, one-time, expiring, head promised. */
  invite(from: string): string {
    const node = this.node(from);
    const inviteId = `sim-invite-${randomUUID()}`;
    const inviteSecret = randomUUID();
    this.invites.set(inviteId, inviteSecret);
    return encodeJoinCode({
      v: 3,
      chain: SIM_CHAIN,
      inviteId,
      inviteSecret,
      hosts: [`sim-${from}`],
      port: 7777,
      head: node.head(),
      expiresAt: Date.now() + 15 * 60_000,
    });
  }

  /**
   * Joins `name` to the chain through an invite from `via`: decode the code,
   * check it names this chain and a live one-time invite, link only to the
   * inviter, catch up
   * to the promised head, then announce. Joining adopts; nothing local is
   * pushed up (the joiner starts empty, as a fresh device does).
   */
  async join(name: string, code: string, via: string): Promise<void> {
    const decoded = decodeJoinCode(code);
    if (decoded.chain !== SIM_CHAIN) {
      throw new Error(`invite names chain ${decoded.chain}, not ${SIM_CHAIN}`);
    }
    if (Date.now() >= decoded.expiresAt) throw new Error("invite has expired");
    if (!tokenMatches(decoded.inviteSecret, this.invites.get(decoded.inviteId) ?? "")) {
      throw new Error("invite is unknown, revoked, or already used");
    }
    this.invites.delete(decoded.inviteId);
    if (!decoded.hosts.includes(`sim-${via}`)) {
      throw new Error(`invite does not name ${via} as a host`);
    }
    this.link(name, via);
    const promised = decoded.head ?? 0;
    await this.until(
      () => this.node(name).head() >= promised,
      `${name} to catch up to the invite's promised head ${String(promised)}`,
    );
    this.node(name).announce();
    await this.settle(`${name} joining`);
  }

  enqueue(frame: QueuedFrame): void {
    this.queue.push(frame);
    if (this.pumping) return;
    this.pumping = true;
    setImmediate(() => this.pump());
  }

  private pump(): void {
    // Iterative, not recursive: a forwarded event enqueues the next frame
    // instead of nesting a delivery inside a delivery, so a long catch-up
    // cannot grow the stack the way a synchronous transport would.
    for (;;) {
      const frame = this.queue.shift();
      if (frame === undefined) break;
      if (frame.link.closed || frame.to.closed) continue;
      frame.to.deliver(frame.raw);
      if (frame.link.budgetSpent(frame)) frame.link.close("cut mid-catch-up");
    }
    this.pumping = false;
  }

  forgetLink(link: SimLink): void {
    const key = this.linkKey(link.a.name, link.b.name);
    if (this.links.get(key) === link) this.links.delete(key);
  }

  /** Waits until `check` holds, or fails naming what never happened. */
  async until(check: () => boolean, label: string, timeoutMs = SETTLE_TIMEOUT_MS): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${label}; heads: ${this.describeHeads()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /**
   * Waits for quiet: no queued frames, no workspace apply in flight, and
   * every head unchanged across three polls. Quiet is the simulation's
   * "sync has finished"; assertions made before it would race delivery.
   */
  async settle(label = "mesh to settle", timeoutMs = SETTLE_TIMEOUT_MS): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let stablePolls = 0;
    let lastHeads = "";
    while (stablePolls < 3) {
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${label}; heads: ${this.describeHeads()}`);
      }
      const heads = this.describeHeads();
      const quiet =
        this.queue.length === 0 &&
        this.nodes.every((node) => node.pendingApplies.size === 0);
      if (quiet && heads === lastHeads) stablePolls += 1;
      else stablePolls = 0;
      lastHeads = heads;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }

  describeHeads(): string {
    return this.nodes.map((node) => `${node.name}=${String(node.head())}`).join(" ");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const link of [...this.links.values()]) link.close("simulation over");
    for (const node of this.nodes) node.store.close();
    await rm(this.root, { recursive: true, force: true });
  }
}

/** Runs `fn` against a fresh mesh and always tears it down. */
export async function withMesh(
  names: readonly string[],
  fn: (mesh: Mesh) => Promise<void>,
): Promise<void> {
  const mesh = await Mesh.create(names);
  try {
    await fn(mesh);
  } finally {
    await mesh.close();
  }
}

/**
 * Every node holds the same events at the same seqs, byte for byte in data.
 * This is the strong form of convergence, expected when one writer at a
 * time wrote and delivery never had to rebase a branch.
 */
export function assertExactConvergence(nodes: readonly SimNode[]): void {
  const first = nodes[0];
  if (first === undefined) throw new Error("no nodes to compare");
  const reference = first.events().map((event) => JSON.stringify(event));
  for (const node of nodes.slice(1)) {
    const mine = node.events().map((event) => JSON.stringify(event));
    if (JSON.stringify(mine) !== JSON.stringify(reference)) {
      const at = mine.findIndex((entry, index) => entry !== reference[index]);
      throw new Error(
        `nodes did not converge exactly: ${first.name} head ${String(first.head())}, ` +
          `${node.name} head ${String(node.head())}, first difference at index ${String(at)}: ` +
          `${first.name} has ${first.ids()[at] ?? "<nothing>"}, ` +
          `${node.name} has ${node.ids()[at] ?? "<nothing>"}`,
      );
    }
  }
}

/**
 * Every node holds the same set of events, whatever local seq each branch
 * landed at. This is the convergence a partition heal can promise today:
 * both branches survive everywhere, in mirrored order (see
 * `src/sync/order.ts`); picking one canonical order is the owner's open
 * conflict-semantics decision, not something a test may quietly choose.
 */
export function assertSameEventSet(nodes: readonly SimNode[]): void {
  const first = nodes[0];
  if (first === undefined) throw new Error("no nodes to compare");
  for (const node of nodes.slice(1)) {
    if (!sameEvents(first.events(), node.events())) {
      const mine = new Set(node.ids());
      const theirs = new Set(first.ids());
      const missing = [...theirs].filter((id) => !mine.has(id));
      const extra = [...mine].filter((id) => !theirs.has(id));
      throw new Error(
        `nodes hold different event sets: ${node.name} is missing [${missing.join(",")}] ` +
          `and has extra [${extra.join(",")}] vs ${first.name} ` +
            `(heads ${first.name}=${String(first.head())} ${node.name}=${String(node.head())})`,
      );
    }
    const ids = node.ids();
    if (new Set(ids).size !== ids.length) {
      throw new Error(`node ${node.name} holds a duplicated event id`);
    }
    node.events().forEach((event, index) => {
      if (event.seq !== index + 1) {
        throw new Error(`node ${node.name} has a gap at index ${String(index)}: seq ${String(event.seq)}`);
      }
    });
  }
}
