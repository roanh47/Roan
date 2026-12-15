import { createHash, timingSafeEqual } from "node:crypto";
import type { Event } from "../protocol/types.js";

/**
 * Invites and device credentials as chain state.
 *
 * An invite is three possible events, folded the same way on every device:
 * `invite_create` (id, SHA-256 of the secret, expiry, who minted it),
 * `invite_revoke` (id, by) and `invite_redeem` (id, the node that joined).
 * The secret itself never enters the chain — only its hash — so syncing the
 * invite state to every member (rule 9) does not hand anyone a usable code.
 * Single use, expiry and revocation are therefore facts every peer can check
 * before it lets a joiner in, not a promise only the minting device keeps.
 *
 * Device credentials ride the same way: `device_credential` binds a node id
 * to the hash of that device's own secret (kept in its `secrets/`), and
 * `node_revoke` takes a device out for good. A revoked node id can never
 * authenticate again, whatever secret it presents; joining again needs a
 * fresh invite and a fresh node id.
 */

/** How long a minted invite stays usable. Long enough to walk to the phone. */
export const INVITE_TTL_MS = 15 * 60_000;

export type InviteStatus = "pending" | "redeemed" | "revoked";

export interface InviteRecord {
  readonly id: string;
  /** SHA-256 hex of the invite secret; the secret itself is never stored. */
  readonly secretHash: string;
  readonly expiresAt: number;
  readonly createdBy: string;
  readonly status: InviteStatus;
  /** Node that redeemed it, when status is "redeemed". */
  readonly redeemedBy: string | null;
}

export type InviteVerdict =
  | { readonly ok: true; readonly invite: InviteRecord }
  | {
      readonly ok: false;
      readonly reason: "unknown" | "invalid" | "expired" | "revoked" | "used";
      readonly message: string;
    };

/** Who may authenticate to this chain, folded from credential/revoke events. */
export interface DeviceAccess {
  /** Node id -> SHA-256 hex of that device's own secret. Newest wins. */
  readonly credentials: ReadonlyMap<string, string>;
  /** Node id -> seq of the `node_revoke` event that took it out. */
  readonly revokedAtSeq: ReadonlyMap<string, number>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** SHA-256 hex of a secret. The only form a secret may take in the chain. */
export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** Constant-time check of a presented secret against a stored hash. */
export function secretMatchesHash(secret: string, hashHex: string): boolean {
  const presented = Buffer.from(hashSecret(secret), "hex");
  let stored: Buffer;
  try {
    stored = Buffer.from(hashHex, "hex");
  } catch {
    return false;
  }
  return presented.length === stored.length && timingSafeEqual(presented, stored);
}

/** Folds invite events into one record per invite id, oldest first. */
export function foldInvites(events: readonly Event[]): Map<string, InviteRecord> {
  const invites = new Map<string, InviteRecord>();
  // A revoke/redeem that folds before its create (a replayed or reordered
  // prefix, a hostile peer) is a tombstone, not a no-op: without it the
  // later create would resurrect an invite that was already spent or
  // killed. The first terminal statement for an id stands, whenever the
  // create itself lands.
  const tombstones = new Map<string, { status: "revoked" | "redeemed"; redeemedBy: string | null }>();
  for (const event of events) {
    const data = asRecord(event.data);
    if (data === null) continue;
    const id = text(data, "id");
    if (id === null) continue;
    if (event.type === "invite_create") {
      const secretHash = text(data, "secretHash");
      const expiresAt = data["expiresAt"];
      if (secretHash === null || typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) continue;
      // A second create for the same id is not a resurrection: ids are
      // random, so a repeat is a replay, and the first statement stands.
      if (invites.has(id)) continue;
      const tombstone = tombstones.get(id);
      invites.set(id, {
        id,
        secretHash,
        expiresAt,
        createdBy: text(data, "by") ?? event.node,
        status: tombstone?.status ?? "pending",
        redeemedBy: tombstone?.redeemedBy ?? null,
      });
    } else if (event.type === "invite_revoke" || event.type === "invite_redeem") {
      const status = event.type === "invite_revoke" ? "revoked" : "redeemed";
      const redeemedBy = event.type === "invite_redeem" ? (text(data, "node") ?? event.node) : null;
      const current = invites.get(id);
      if (current === undefined) {
        if (!tombstones.has(id)) tombstones.set(id, { status, redeemedBy });
        continue;
      }
      if (current.status !== "pending") continue;
      invites.set(id, { ...current, status, redeemedBy });
    }
  }
  return invites;
}

/**
 * May this presented invite join right now? Every refusal names its reason
 * in words the joiner can act on; none of them echo the secret.
 */
export function evaluateInvite(
  invites: ReadonlyMap<string, InviteRecord>,
  id: string,
  secret: string,
  now: number,
): InviteVerdict {
  const invite = invites.get(id);
  if (invite === undefined) {
    return { ok: false, reason: "unknown", message: "this invite is not known to this chain; make a fresh invite on a device that is already in" };
  }
  if (!secretMatchesHash(secret, invite.secretHash)) {
    return { ok: false, reason: "invalid", message: "this invite code does not match; copy the whole code from the other device" };
  }
  if (invite.status === "revoked") {
    return { ok: false, reason: "revoked", message: "this invite was revoked; make a fresh invite on a device that is already in" };
  }
  if (invite.status === "redeemed") {
    return { ok: false, reason: "used", message: "this invite was already used; invites work once, so make a fresh one" };
  }
  if (now >= invite.expiresAt) {
    return { ok: false, reason: "expired", message: "this invite has expired; make a fresh invite on a device that is already in" };
  }
  return { ok: true, invite };
}

/** Folds `device_credential` and `node_revoke` events into who may sync. */
export function foldDeviceAccess(events: readonly Event[]): DeviceAccess {
  const credentials = new Map<string, string>();
  const revokedAtSeq = new Map<string, number>();
  for (const event of events) {
    const data = asRecord(event.data);
    if (data === null) continue;
    if (event.type === "device_credential") {
      const node = text(data, "node");
      const secretHash = text(data, "secretHash");
      if (node !== null && secretHash !== null) credentials.set(node, secretHash);
    } else if (event.type === "node_revoke") {
      const node = text(data, "node");
      // The first revocation is the one that counts for "events after this
      // seq from that node are refused"; a repeat changes nothing.
      if (node !== null && !revokedAtSeq.has(node)) revokedAtSeq.set(node, event.seq);
    }
  }
  return { credentials, revokedAtSeq };
}
