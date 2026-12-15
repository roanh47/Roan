import { randomUUID } from "node:crypto";
import {
  evaluateInvite,
  foldDeviceAccess,
  foldInvites,
  hashSecret,
  secretMatchesHash,
} from "../chain/invites.js";
import { foldNodeRoster } from "../chain/nodes.js";
import { tokenMatches } from "../transport/peer-connection.js";
import { ACCESS_TYPES, type AuthorizeResult, type InviteSession } from "./invites.js";

/**
 * Who may sync, decided from the peer hello against the chain: revocation,
 * registered device secret, one-time invite redemption, legacy migration.
 * Split from invites.ts (minting/revoking) because the two concerns only
 * share the folds. Every refusal is audited with its outcome and never
 * with a code or secret; failed invite attempts are rate-limited per source.
 */

/** Failed invite attempts per source before the door stops answering. */
const MAX_FAILURES_PER_SOURCE = 10;
const FAILURE_WINDOW_MS = 5 * 60_000;

function rateLimited(failures: Map<string, number[]>, source: string, at: number): boolean {
  const recent = (failures.get(source) ?? []).filter((when) => at - when < FAILURE_WINDOW_MS);
  failures.set(source, recent);
  return recent.length >= MAX_FAILURES_PER_SOURCE;
}

function recordFailure(failures: Map<string, number[]>, source: string, at: number): void {
  if (failures.size > 1024) failures.clear();
  const recent = failures.get(source) ?? [];
  recent.push(at);
  failures.set(source, recent);
}

/**
 * Decide whether a peer hello may sync. Order matters: revocation beats
 * everything, a registered device secret beats an invite, and the legacy
 * shared token only still works for a known node that has not registered
 * its own secret in this copy of the chain yet.
 */
export function authorizePeer(
  session: InviteSession | null,
  hello: { readonly node: string; readonly inviteId?: string; readonly inviteSecret?: string },
  presentedToken: string | null,
  source: string,
  deps: {
    readonly audit: (decision: "allow" | "deny", reason: string) => void;
    readonly now: () => number;
    readonly failures: Map<string, number[]>;
    readonly onRedeemed: (inviteId: string) => void;
  },
): AuthorizeResult {
  if (session === null) return { ok: false, message: "this device has no chain yet" };
  const events = session.store.readTypes(session.identity.chainId, [...ACCESS_TYPES]);
  const invites = foldInvites(events);
  const access = foldDeviceAccess(events);
  const roster = foldNodeRoster(events);
  const deny = (message: string, auditReason: string): AuthorizeResult => {
    deps.audit("deny", auditReason);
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
    if (rateLimited(deps.failures, source, deps.now())) {
      return deny(
        "too many failed invite attempts; wait a few minutes and try again",
        `invite attempt from ${source} refused: rate limited`,
      );
    }
    const verdict = evaluateInvite(invites, hello.inviteId, hello.inviteSecret, deps.now());
    if (!verdict.ok) {
      recordFailure(deps.failures, source, deps.now());
      return deny(verdict.message, `invite ${hello.inviteId} refused for ${hello.node} from ${source}: ${verdict.reason}`);
    }
    if (presentedToken === null || presentedToken.length === 0) {
      recordFailure(deps.failures, source, deps.now());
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
    deps.onRedeemed(hello.inviteId);
    deps.audit("allow", `invite ${hello.inviteId} redeemed by ${hello.node} from ${source}`);
    return { ok: true, via: "invite" };
  }
  const legacy = session.identity.legacyToken;
  const knownNode = roster.visible.some((entry) => entry.node === hello.node);
  if (
    presentedToken !== null &&
    legacy !== undefined &&
    tokenMatches(presentedToken, legacy) &&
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

