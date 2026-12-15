import { randomBytes, randomUUID } from "node:crypto";
import { foldDeviceAccess, hashSecret, secretMatchesHash } from "../chain/invites.js";
import { foldNodeRoster } from "../chain/nodes.js";
import type { EventStore } from "../chain/store.js";
import type { Identity } from "./identity.js";

/**
 * Giving this device a secret of its own.
 *
 * Before invites, every device held the same chain token, so taking one
 * device out could not take its credential away — it knew everyone's. Now
 * each device registers the hash of its own secret (`device_credential`)
 * and peers check that. A device from the shared-token era migrates on
 * start: it mints a fresh secret, keeps the shared token as `legacyToken`
 * in secrets/ (so a peer that has not seen the registration yet can still
 * let it in once, to sync the registration), and appends the credential.
 *
 * A joiner that has not redeemed yet must not do any of this: its local
 * chain is empty, and writing to it before adopting the real chain would
 * fork seq 1. Its credential is registered by the peer it redeems with.
 */
export function ensureOwnCredential(
  store: EventStore,
  identity: Identity,
): { readonly identity: Identity; readonly changed: boolean } {
  const events = store.readTypes(identity.chainId, [
    "device_credential",
    "node_revoke",
    "node",
    "node_remove",
  ]);
  const access = foldDeviceAccess(events);
  if (access.revokedAtSeq.has(identity.nodeId)) return { identity, changed: false };
  const registered = access.credentials.get(identity.nodeId);
  if (registered !== undefined && secretMatchesHash(identity.token, registered)) return { identity, changed: false };

  const roster = foldNodeRoster(events);
  const known = roster.visible.some((entry) => entry.node === identity.nodeId);
  const freshChain = roster.visible.length === 0 && identity.inviteId === undefined;
  if (!known && !freshChain) {
    // Not in this chain's roster and holding an invite: redemption registers
    // the credential. Writing anything now would fork the chain it adopts.
    return { identity, changed: false };
  }

  const migrated: Identity = {
    ...identity,
    token: randomBytes(32).toString("base64url"),
    legacyToken: identity.legacyToken ?? identity.token,
  };
  store.append(identity.chainId, {
    id: randomUUID(),
    node: identity.nodeId,
    type: "device_credential",
    data: { node: identity.nodeId, secretHash: hashSecret(migrated.token) },
  });
  return { identity: migrated, changed: true };
}
