/**
 * Partial-mesh routing for delegations.
 *
 * The chain replicates transitively: with links A–B and B–C but no A–C,
 * a delegation request A appends still reaches C through B, and C's
 * answer returns the same way. So "I cannot dial the target directly"
 * is not "the target cannot be reached" — it only becomes a refusal
 * when this device holds no live peer link at all to carry the request.
 */

export type RelayRoute =
  | { readonly kind: "direct" }
  | { readonly kind: "mesh"; readonly via: readonly string[] }
  | { readonly kind: "unreachable"; readonly reason: string };

export function decideRoute(input: {
  readonly targetName: string;
  readonly host: string;
  readonly port: number;
  /** Null when no probe was possible (no announced address). */
  readonly directReachable: boolean | null;
  readonly meshPeers: readonly string[];
}): RelayRoute {
  if (input.directReachable === true) return { kind: "direct" };
  if (input.meshPeers.length > 0) return { kind: "mesh", via: input.meshPeers };
  if (input.host.length === 0) {
    return {
      kind: "unreachable",
      reason: `${input.targetName} has not announced an address, so it cannot be reached from here`,
    };
  }
  return {
    kind: "unreachable",
    reason:
      `${input.targetName} is not reachable at ${input.host}:${String(input.port)} ` +
      "and no peer link is up to carry the request through the mesh — is it on and is Tailscale up?",
  };
}

/**
 * Requests this process is already carrying out, per store. In a partial
 * mesh the same event can be applied more than once (two paths, a
 * restart replay); running a delegated write twice is the one outcome
 * nobody asked for.
 */
const inFlight = new WeakMap<object, Set<string>>();

/** Claims a request for serving; false when it is already being served. */
export function claimRequest(store: object, requestId: string): boolean {
  let serving = inFlight.get(store);
  if (serving === undefined) {
    serving = new Set();
    inFlight.set(store, serving);
  }
  if (serving.has(requestId)) return false;
  serving.add(requestId);
  return true;
}

export function releaseRequest(store: object, requestId: string): void {
  inFlight.get(store)?.delete(requestId);
}
