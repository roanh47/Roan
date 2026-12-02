import type { Event } from "../protocol/types.js";
import type { PeerLinkStatus } from "./peers.js";

/**
 * The sync self-test: one probe event, then a report per device.
 *
 * The probe is written by exactly one node (the one that ran the test), so the
 * one-writer rule holds. The other nodes never write: the test asks every peer
 * link to reconnect, and a peer is confirmed when the head it reports in its
 * hello is at or past the probe. A device that never comes back is pending,
 * which is the honest answer for "not reachable right now".
 *
 * A probe carries { id, at, by }; folds that do not know the type ignore it.
 */

export interface SyncProbe {
  readonly id: string;
  readonly seq: number;
  readonly at: number;
  readonly by: string;
}

export interface SyncTestNode {
  readonly node: string;
  /** The head this node reported on its live link; null when none is live. */
  readonly head: number | null;
  /** The peer's hello carried at or past the probe. */
  readonly confirmed: boolean;
  readonly lastSeen: number | null;
  readonly connected: boolean;
}

export interface SyncTestReport {
  readonly probe: SyncProbe;
  readonly nodes: readonly SyncTestNode[];
  readonly pending: readonly string[];
  readonly ok: boolean;
}

/** A probe older than this belongs to a test nobody is waiting for any more. */
export const PROBE_TTL_MS = 10 * 60_000;

/** The newest probe on the chain, or null when there is none (or it is stale). */
export function latestProbe(events: readonly Event[], now = Date.now()): SyncProbe | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event === undefined || event.type !== "probe") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null) continue;
    const record = data as { id?: unknown; at?: unknown; by?: unknown };
    if (typeof record.id !== "string" || record.id.length === 0) continue;
    if (typeof record.at !== "number" || !Number.isFinite(record.at)) continue;
    if (now - record.at > PROBE_TTL_MS) return null;
    return {
      id: record.id,
      seq: event.seq,
      at: record.at,
      by: typeof record.by === "string" ? record.by : event.node,
    };
  }
  return null;
}

/**
 * Build the report from the newest probe and the links this daemon holds.
 * `self` wrote the probe and counts as confirmed; every other roster node is
 * confirmed only when a live link reports a head at or past the probe.
 */
export function testReport(
  events: readonly Event[],
  self: string,
  roster: readonly string[],
  links: readonly PeerLinkStatus[],
  now = Date.now(),
): SyncTestReport | null {
  const probe = latestProbe(events, now);
  if (probe === null) return null;

  const expected = roster.length > 0 ? roster : [self];
  const nodes: SyncTestNode[] = expected.map((node) => {
    if (node === self) {
      return { node, head: null, confirmed: true, lastSeen: now, connected: true };
    }
    const own = links.filter((link) => link.node === node);
    const live = own.filter((link) => link.connected && link.head !== null);
    const head = live.reduce<number | null>(
      (best, link) => (link.head === null ? best : Math.max(best ?? link.head, link.head)),
      null,
    );
    const lastSeen = own.reduce<number | null>(
      (best, link) => (link.lastSeen === null ? best : Math.max(best ?? link.lastSeen, link.lastSeen)),
      null,
    );
    return {
      node,
      head,
      confirmed: head !== null && head >= probe.seq,
      lastSeen,
      connected: own.some((link) => link.connected),
    };
  });

  const pending = nodes.filter((node) => !node.confirmed).map((node) => node.node);
  return { probe, nodes, pending, ok: pending.length === 0 };
}
