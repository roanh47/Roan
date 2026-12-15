import { randomBytes, randomUUID } from "node:crypto";
import {
  INVITE_TTL_MS,
  evaluateInvite,
  foldDeviceAccess,
  foldInvites,
  hashSecret,
  secretMatchesHash,
  type InviteRecord,
} from "../chain/invites.js";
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

const ACCESS_TYPES = [
  "invite_create",
  "invite_revoke",
  "invite_redeem",
  "device_credential",
  "node",
  "node_remove",
  "node_revoke",
] as const;

/** Failed invite attempts per source before the door stops answering. */
const MAX_FAILURES_PER_SOURCE = 10;
const FAILURE_WINDOW_MS = 5 * 60_000;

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

  /**
   * Decide whether a peer hello may sync. Order matters: revocation beats
   * everything, a registered device secret beats an invite, and the legacy
   * shared token only still works for a known node that has not registered
   * its own secret in this copy of the chain yet.
   */
  authorize(
    hello: { readonly node: string; readonly inviteId?: string; readonly inviteSecret?: string },
    presentedToken: string | null,
    source: string,
  ): AuthorizeResult {
    const session = this.options.session();
    if (session === null) return { ok: false, message: "this device has no chain yet" };
    const { invites, access, roster } = this.folds(session);
    const deny = (message: string, auditReason: string): AuthorizeResult => {
      this.audit("deny", auditReason);
      return { ok: false, message };
    };

    if (access.revokedAtSeq.has(hello.node)) {
      return deny(
        "this device was revoked from the chain; it cannot rejoin with its old credentials. " +
          "Join again with a fresh invite to come back as a new device.",
        `revoked device ${hello.node} tried to sync from ${source} and was refused`,
      );
    }
    const credential = access.credentials.get(hello.node);
    if (presentedToken !== null && credential !== undefined && secretMatchesHash(presentedToken, credential)) {
      return { ok: true, via: "credential" };
    }
    if (hello.inviteId !== undefined && hello.inviteSecret !== undefined) {
      if (this.rateLimited(source)) {
        return deny(
          "too many failed invite attempts; wait a few minutes and try again",
          `invite attempt from ${source} refused: rate limited`,
        );
      }
      const verdict = evaluateInvite(invites, hello.inviteId, hello.inviteSecret, this.now());
      if (!verdict.ok) {
        this.recordFailure(source);
        return deny(verdict.message, `invite ${hello.inviteId} refused for ${hello.node} from ${source}: ${verdict.reason}`);
      }
      if (presentedToken === null || presentedToken.length === 0) {
        this.recordFailure(source);
        return deny("joining device presented no device secret", `invite ${hello.inviteId} refused for ${hello.node}: no device secret`);
      }
      // Redeem and register in one breath, before any chain data flows: the
      // invite is dead from this seq on, and this node has its own secret.
      session.store.append(session.identity.chainId, {
        id: randomUUID(),
        node: session.identity.nodeId,
        type: "invite_redeem",
        data: { id: hello.inviteId, node: hello.node },
      });
      session.store.append(session.identity.chainId, {
        id: randomUUID(),
        node: session.identity.nodeId,
        type: "device_credential",
        data: { node: hello.node, secretHash: hashSecret(presentedToken) },
      });
      if (this.outstanding?.id === hello.inviteId) this.outstanding = null;
      this.audit("allow", `invite ${hello.inviteId} redeemed by ${hello.node} from ${source}`);
      return { ok: true, via: "invite" };
    }
    const legacy = session.identity.legacyToken;
    const knownNode = roster.visible.some((entry) => entry.node === hello.node);
    if (
      presentedToken !== null &&
      legacy !== undefined &&
      presentedToken === legacy &&
      knownNode &&
      (credential === undefined || secretMatchesHash(presentedToken, credential))
    ) {
      return { ok: true, via: "legacy" };
    }
    return deny(
      "this device is not a member of the chain; join with a fresh invite",
      `unknown device ${hello.node} tried to sync from ${source} and was refused`,
    );
  }

  private rateLimited(source: string): boolean {
    const at = this.now();
    const recent = (this.failures.get(source) ?? []).filter((when) => at - when < FAILURE_WINDOW_MS);
    this.failures.set(source, recent);
    return recent.length >= MAX_FAILURES_PER_SOURCE;
  }

  private recordFailure(source: string): void {
    if (this.failures.size > 1024) this.failures.clear();
    const recent = this.failures.get(source) ?? [];
    recent.push(this.now());
    this.failures.set(source, recent);
  }
}
