import { randomBytes, randomUUID } from "node:crypto";
import {
  INVITE_TTL_MS,
  foldDeviceAccess,
  foldInvites,
  hashSecret,
  type InviteRecord,
} from "../chain/invites.js";
import { authorizePeer } from "./peer-authorize.js";
import { foldNodeRoster } from "../chain/nodes.js";
import type { EventStore } from "../chain/store.js";
import type { AuditLog } from "../safety/audit-log.js";
import { encodeJoinCode } from "./control-protocol.js";
import type { Identity } from "./identity.js";

/**
 * Minting, revoking and redeeming invites on this device, plus the peer
 * authorisation that decides who may sync.
 *
 * The chain holds the invite facts (hash, expiry, status — see
 * chain/invites.ts); this service is the only writer of those events on this
 * device and the only place an invite secret exists besides the code the
 * owner copies. The outstanding code is kept in memory only: a restart drops
 * it, and the owner mints a fresh one, which is also how a leaked code is
 * killed. Every attempt — mint, revoke, redeem, refusal — lands in the
 * local audit log with its outcome and never with a code or secret.
 */

export interface InviteSession {
  readonly identity: Identity;
  readonly store: EventStore;
}

export interface MintedInvite {
  readonly id: string;
  readonly code: string;
  readonly expiresAt: number;
}

export type AuthorizeResult =
  | { readonly ok: true; readonly via: "credential" | "invite" | "legacy" }
  | { readonly ok: false; readonly message: string };

export interface InviteServiceOptions {
  readonly session: () => InviteSession | null;
  /** Dialable addresses for the code, best first; empty means cannot invite. */
  readonly hosts: () => readonly string[];
  readonly port: number;
  readonly audit?: AuditLog;
  readonly now?: () => number;
}

export const ACCESS_TYPES = [
  "invite_create",
  "invite_revoke",
  "invite_redeem",
  "device_credential",
  "node",
  "node_remove",
  "node_revoke",
] as const;

export class InviteService {
  private outstanding: { id: string; secret: string; expiresAt: number } | null = null;
  private readonly failures = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(private readonly options: InviteServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  private audit(decision: "allow" | "deny", reason: string): void {
    try {
      this.options.audit?.record({ tool: "pairing", decision, paths: [], reason });
    } catch {
      // The log is a record, not an arbiter: a failed write never blocks pairing.
    }
  }

  private folds(session: InviteSession) {
    const events = session.store.readTypes(session.identity.chainId, [...ACCESS_TYPES]);
    return {
      invites: foldInvites(events),
      access: foldDeviceAccess(events),
      roster: foldNodeRoster(events),
    };
  }

  /** Mint a fresh invite. Authenticated app frames only; never a state read. */
  mint(): MintedInvite {
    const session = this.options.session();
    if (session === null) throw new Error("create or join a chain before inviting a device");
    const hosts = this.options.hosts();
    if (hosts.length === 0) {
      throw new Error(
        "this device has no address another device can dial (loopback only), so an invite would not work; " +
          "bind a LAN or Tailscale address first",
      );
    }
    if (this.folds(session).access.revokedAtSeq.has(session.identity.nodeId)) {
      throw new Error("this device was revoked from the chain and cannot invite others");
    }
    const id = randomBytes(9).toString("base64url");
    const secret = randomBytes(18).toString("base64url");
    const expiresAt = this.now() + INVITE_TTL_MS;
    session.store.append(session.identity.chainId, {
      id: randomUUID(),
      node: session.identity.nodeId,
      type: "invite_create",
      data: { id, secretHash: hashSecret(secret), expiresAt, by: session.identity.nodeId },
    });
    this.outstanding = { id, secret, expiresAt };
    this.audit("allow", `invite ${id} minted by ${session.identity.nodeId}, expires ${new Date(expiresAt).toISOString()}`);
    const minted = this.current();
    if (minted === null) throw new Error("the invite could not be encoded for this device");
    return minted;
  }

  /**
   * The minted code still worth showing, or null once it is dead. The code
   * is re-encoded on each read with the current head and routes — same
   * invite, same expiry — so the head it promises a joiner is never stale.
   */
  current(): MintedInvite | null {
    const session = this.options.session();
    if (session === null || this.outstanding === null) return null;
    const record = this.folds(session).invites.get(this.outstanding.id);
    if (record === undefined || record.status !== "pending" || this.now() >= record.expiresAt) {
      this.outstanding = null;
      return null;
    }
    const hosts = this.options.hosts();
    if (hosts.length === 0) return null;
    return {
      id: this.outstanding.id,
      expiresAt: this.outstanding.expiresAt,
      code: encodeJoinCode({
        v: 3,
        chain: session.identity.chainId,
        inviteId: this.outstanding.id,
        inviteSecret: this.outstanding.secret,
        hosts,
        port: this.options.port,
        head: session.store.head(session.identity.chainId),
        expiresAt: this.outstanding.expiresAt,
      }),
    };
  }

  /** Every invite the chain knows, oldest first, expiry derived. */
  list(): readonly (Omit<InviteRecord, "secretHash" | "status"> & {
    readonly status: InviteRecord["status"] | "expired";
  })[] {
    const session = this.options.session();
    if (session === null) return [];
    const at = this.now();
    return [...this.folds(session).invites.values()].map((invite) => ({
      id: invite.id,
      expiresAt: invite.expiresAt,
      createdBy: invite.createdBy,
      redeemedBy: invite.redeemedBy,
      status: invite.status === "pending" && at >= invite.expiresAt ? "expired" : invite.status,
    }));
  }

  /** Revoke a pending invite before it is used. */
  revoke(id: string): void {
    const session = this.options.session();
    if (session === null) throw new Error("create or join a chain before revoking an invite");
    const record = this.folds(session).invites.get(id);
    if (record === undefined) throw new Error(`no invite ${id} in this chain`);
    if (record.status !== "pending") throw new Error(`invite ${id} was already ${record.status}`);
    if (this.now() >= record.expiresAt) throw new Error(`invite ${id} has already expired`);
    session.store.append(session.identity.chainId, {
      id: randomUUID(),
      node: session.identity.nodeId,
      type: "invite_revoke",
      data: { id, by: session.identity.nodeId },
    });
    if (this.outstanding?.id === id) this.outstanding = null;
    this.audit("allow", `invite ${id} revoked by ${session.identity.nodeId} before use`);
  }

  /** Decide whether a peer hello may sync; see peer-authorize.ts. */
  authorize(
    hello: { readonly node: string; readonly inviteId?: string; readonly inviteSecret?: string },
    presentedToken: string | null,
    source: string,
  ): AuthorizeResult {
    return authorizePeer(this.options.session(), hello, presentedToken, source, {
      audit: (decision, reason) => this.audit(decision, reason),
      now: this.now,
      failures: this.failures,
      onRedeemed: (inviteId) => {
        if (this.outstanding?.id === inviteId) this.outstanding = null;
      },
    });
  }

}
