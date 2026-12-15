import { foldDeviceAccess } from "../chain/invites.js";
import type { EventStore } from "../chain/store.js";
import type { AppendOutcome, Event, NodeStore, Unsubscribe } from "../sync/types.js";

/**
 * The daemon's EventStore seen the way replication wants to see it.
 *
 * `sync` is written against `NodeStore` and knows nothing about SQLite; this is
 * the one place where the two meet. All state lives in the database, so a
 * second process opening the same file sees the same chain.
 */
export class ChainNodeStore implements NodeStore {
  /** Called after an event from a peer is durable, so the daemon can act on it. */
  private onApplied: ((event: Event) => void) | null = null;
  /** Revoked node -> revoke seq, cached against the head it was folded at. */
  private revokedCache: { head: number; revokedAtSeq: ReadonlyMap<string, number> } | null = null;

  constructor(
    private readonly store: EventStore,
    readonly nodeId: string,
    readonly chain: string,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  /** Every replicated event passes here, still quiet towards replication. */
  watchApplied(listener: (event: Event) => void): void {
    this.onApplied = listener;
  }

  head(): number {
    return this.store.head(this.chain);
  }

  idAt(seq: number): string | undefined {
    return this.store.idAt(this.chain, seq);
  }

  has(id: string): boolean {
    return this.store.hasEvent(this.chain, id);
  }

  /**
   * `since(0)` means "I have nothing", which the store cannot express: it reads
   * from seq 1 upward. The store also caps a page at 10.000, so a long chain is
   * read in pages instead of silently truncated.
   */
  since(from: number): Event[] {
    const start = from < 1 ? 1 : from;
    const events: Event[] = [];
    let cursor = start;
    for (;;) {
      const page = this.store.read(this.chain, cursor, 10000) as unknown as Event[];
      events.push(...page);
      if (page.length < 10000) break;
      cursor = (page[page.length - 1]?.seq ?? cursor) + 1;
    }
    return events;
  }

  /** Only the events of one type, parsed by SQLite's filter, not by scanning. */
  eventsOfType(type: string): Event[] {
    return this.store.readTypes(this.chain, [type as never]) as unknown as Event[];
  }

  /**
   * Writes only on `head() + 1`. Same seq with the same id is a duplicate; same
   * seq with a different id means the chain diverged and the caller must be told
   * rather than have one side silently win.
   */
  /**
   * Events a revoked device authored after its revocation are refused, so a
   * kicked device cannot keep writing through a peer that has not cut it off
   * yet. Its earlier events still sync: they are history, and a fresh joiner
   * needs them to reach the revocation itself.
   */
  private refusedByRevocation(event: Event, extra: readonly Event[] = []): boolean {
    const head = this.head();
    if (this.revokedCache === null || this.revokedCache.head !== head) {
      const events = this.store.readTypes(this.chain, ["node_revoke"]);
      this.revokedCache = {
        head,
        revokedAtSeq: foldDeviceAccess(events as never).revokedAtSeq,
      };
    }
    let revokedAt = this.revokedCache.revokedAtSeq.get(event.node);
    if (revokedAt === undefined && extra.length > 0) {
      revokedAt = foldDeviceAccess(extra as never).revokedAtSeq.get(event.node);
    }
    return revokedAt !== undefined && event.seq > revokedAt;
  }

  append(event: Event): AppendOutcome {
    if (this.refusedByRevocation(event)) {
      this.log(`peer: refused event ${event.id} from revoked device ${event.node}`);
      return { status: "conflict", existingId: "" };
    }
    const head = this.head();
    if (event.seq <= head) {
      const existing = this.idAt(event.seq);
      if (existing === event.id) {
        return { status: "duplicate" };
      }
      return { status: "conflict", existingId: existing ?? "" };
    }
    if (event.seq !== head + 1) {
      return { status: "conflict", existingId: "" };
    }
    // Notify like any other append. The event came *from* a peer, so the
    // session that received it recognises the id and stays quiet; every other
    // session (a link to a third node, or a second link to the same one) has
    // never seen it and forwards it. That is the difference between a mesh
    // where only direct neighbours converge and one where the chain reaches
    // nodes that never spoke to each other.
    this.store.append(this.chain, event as never);
    this.applied(event);
    return { status: "appended" };
  }

  /** One page of `since`, so a catch-up never holds the whole chain. */
  sinceBatch(from: number, limit: number): Event[] {
    return this.store.read(this.chain, Math.max(1, from), limit) as unknown as Event[];
  }

  /**
   * A contiguous catch-up run in one transaction. Replication has already
   * checked contiguity and duplicates; the head check here keeps this
   * store's invariant if a caller ever offers anything else, by falling
   * back to the one-by-one path that reports conflicts properly.
   */
  appendBatch(events: readonly Event[]): AppendOutcome[] {
    if (events.some((event) => this.refusedByRevocation(event, events))) {
      // One poisoned event refuses the batch: applying a prefix would leave
      // a gap the next frame can never fill honestly.
      return events.map(() => ({ status: "conflict" as const, existingId: "" }));
    }
    const head = this.head();
    const contiguous = events.every((event, i) => event.seq === head + 1 + i);
    if (!contiguous) return events.map((event) => this.append(event));
    this.store.appendBatch(this.chain, events as never);
    for (const event of events) this.applied(event);
    return events.map(() => ({ status: "appended" as const }));
  }

  /**
   * The applied-event hook (broadcast, workspace files, relay) runs after
   * the event is durable. Its failure is logged and contained: letting it
   * throw would report a committed append as failed and fail the whole
   * replication session over one bad workspace file or broadcast.
   */
  private applied(event: Event): void {
    try {
      this.onApplied?.(event);
    } catch (error) {
      this.log(
        `peer: applied-event handling failed for ${event.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Local appends reach replication through the store, so every writer — the
   * app's message, a turn, a tool — is covered without being wired separately.
   */
  subscribe(listener: (event: Event) => void): Unsubscribe {
    return this.store.onAppend((event) => {
      if (event.chain === this.chain) listener(event);
    });
  }
}
