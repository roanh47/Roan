/**
 * The local socket between the app and the daemon on the same machine.
 *
 * This is not the peer protocol: nothing here goes over the network, and a peer
 * never sees these frames. It exists so the app can ask "what state are you in"
 * and tell the daemon to create or join a chain without any command line.
 */

export interface StateRequest { readonly t: "state" }

export interface CreateChainRequest { readonly t: "create_chain" }

export interface JoinChainRequest {
  readonly t: "join_chain";
  /** The code the user pasted or scanned. Opaque to the app. */
  readonly code: string;
}

export interface PeersRequest { readonly t: "peers" }

export type ControlRequest = StateRequest | CreateChainRequest | JoinChainRequest | PeersRequest;

export interface DaemonState {
  readonly onboarding: boolean;
  readonly chain: string | null;
  readonly node: string | null;
  readonly head: number;
  readonly peers: readonly string[];
  /**
   * The devices this chain shows now, newest fact per node, with the ones a
   * `node_remove` took out left out. A device that announces itself again comes
   * back: a tombstone is "nobody heard from it", not "gone for good".
   */
  readonly nodes: readonly {
    readonly node: string;
    readonly name: string;
    readonly host: string;
    readonly port: number;
    /**
     * Whether this node counts as present now. The local node is live while its
     * daemon runs; a peer is live when it is connected or recently spoke.
     */
    readonly live?: boolean;
    /** Epoch ms this device was last heard from (link or announcement). */
    readonly lastSeen?: number | null;
  }[];
  /** Devices a `node_revoke` took out for good, newest statement per node. */
  readonly revokedNodes?: readonly { readonly node: string; readonly name: string }[];
  /** True when this very device has been revoked by another member. */
  readonly selfRevoked?: boolean;
  /**
   * The outstanding invite code another device pastes in, or null when none
   * is minted (or it expired/was revoked/redeemed). Minting is explicit:
   * state never creates one as a side effect of being read.
   */
  readonly invite: string | null;
  /** When the outstanding invite stops working, epoch ms. */
  readonly inviteExpiresAt?: number | null;
  /** Every invite this chain knows, newest last; secrets are never in here. */
  readonly invites?: readonly {
    readonly id: string;
    readonly expiresAt: number;
    readonly status: "pending" | "redeemed" | "revoked" | "expired";
    readonly createdBy: string;
    readonly redeemedBy: string | null;
  }[];
  /**
   * How this device stands against the chain it joined: the head the invite
   * promised and whether this device has reached it. Absent before a chain
   * exists, so a fresh device is not "0 of 0 synced".
   */
  readonly sync?: {
    readonly targetHead: number | null;
    readonly upToDate: boolean;
    /** The newest self-test, when one is recent: per node, whether it caught up. */
    readonly test?: {
      readonly probe: { readonly id: string; readonly seq: number; readonly at: number; readonly by: string };
      readonly nodes: readonly {
        readonly node: string;
        readonly head: number | null;
        readonly confirmed: boolean;
        readonly lastSeen: number | null;
        readonly connected: boolean;
      }[];
      readonly pending: readonly string[];
      readonly ok: boolean;
    };
    /** Device-control grants: which nodes this device lets ask it for commands. */
    readonly grants?: readonly { readonly node: string; readonly enabled: boolean }[];
    /** Every peer link, both directions: what the Sync screen shows per device. */
    readonly peers?: readonly {
      readonly node: string;
      readonly endpoint: string;
      readonly direction: "inbound" | "outbound";
      readonly connected: boolean;
      readonly head: number | null;
      readonly lastSeen: number | null;
      readonly status: string;
    }[];
  };
  readonly model?: string;
  readonly provider?: string;
  /** A provider/model was chosen (not the untouched first-run default). */
  readonly modelConfigured?: boolean;
  /** The synced first-run setup guide dismissal. */
  readonly setupGuideDismissed?: boolean;
  /** How the app should look: dark, light or system. */
  readonly theme?: "latte" | "frappe" | "macchiato" | "mocha";
  readonly fontSize?: "small" | "normal" | "large" | "xlarge";
  readonly accent?: "rosewater" | "flamingo" | "pink" | "mauve" | "red" | "maroon" | "peach" | "yellow" | "green" | "teal" | "sky" | "sapphire" | "blue" | "lavender";
  /** Permission preset: ask / accept-edits / open (default). */
  readonly permissionMode?: "ask" | "accept-edits" | "open";
  /** Keybinding overrides (action → chord); synced settings. */
  readonly keybindings?: Readonly<Record<string, string>>;
  readonly sessions?: readonly {
    readonly id: string;
    readonly title: string;
    readonly messages: number;
    readonly ephemeral?: boolean;
    /** Set when this conversation branched from an earlier point in another. */
    readonly branchOf?: { readonly session: string; readonly seq: number };
  }[];
  /** Conversations the owner archived: still in the chain, hidden from the drawer. */
  readonly archivedSessions?: readonly { readonly id: string; readonly title: string; readonly messages: number }[];
  readonly activeSession?: string | null;
}

export interface StateResponse { readonly t: "state"; readonly data: DaemonState }

export interface ChainResponse {
  readonly t: "chain";
  readonly chain: string;
  readonly node: string;
  /** Present after creating a chain: hand this to the next machine. */
  readonly invite?: string;
  /** When that invite stops working, epoch ms. */
  readonly inviteExpiresAt?: number;
  /** The head this device has right now, so a joiner knows what it already holds. */
  readonly head?: number;
  /** On join: the head the invite promises. The app shows "syncing" until this is reached. */
  readonly targetHead?: number;
}

export interface ControlError { readonly t: "control_error"; readonly message: string }

export type ControlResponse = StateResponse | ChainResponse | ControlError;

/**
 * A join code (v3) carries every way to reach a member and a one-time invite:
 * an id plus a secret whose hash — never the secret — is in the chain with an
 * expiry. `hosts` is ordered best-first: the joiner dials them all until one
 * opens. The code carries no chain token: the joiner proves the invite to a
 * peer, registers its own device secret, and never learns anyone else's.
 *
 * v1/v2 codes carried the permanent shared chain token and never expired.
 * They are refused now, with the reason, rather than honoured forever.
 */
export interface JoinCode {
  readonly v: 3;
  readonly chain: string;
  readonly inviteId: string;
  readonly inviteSecret: string;
  readonly hosts: readonly string[];
  readonly port: number;
  /** The head the inviter held when the code was minted. */
  readonly head?: number;
  /** When the invite stops working, epoch ms; shown before joining. */
  readonly expiresAt: number;
}

/** Compact keys: the code is pasted and QR-encoded, so bytes are user-facing. */
export function encodeJoinCode(code: JoinCode): string {
  return Buffer.from(
    JSON.stringify({
      v: 3,
      c: code.chain,
      i: code.inviteId,
      s: code.inviteSecret,
      h: code.hosts,
      p: code.port,
      ...(code.head === undefined ? {} : { n: code.head }),
      e: code.expiresAt,
    }),
    "utf8",
  ).toString("base64url");
}

export function decodeJoinCode(text: string): JoinCode {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(text.trim(), "base64url").toString("utf8"));
  } catch {
    throw new Error("this is not a Roan invite code");
  }
  if (typeof parsed !== "object" || parsed === null) throw new Error("this is not a Roan invite code");
  const p = parsed as Record<string, unknown>;
  if (p["v"] === 1 || p["v"] === 2) {
    throw new Error(
      "this invite code is from an older Roan and no longer works: old codes never expired, " +
        "so they were retired. Make a fresh invite in Settings, Sync, on a device that is already in.",
    );
  }
  if (p["v"] !== 3) throw new Error("this invite code is from another version of Roan");
  const chain = p["c"];
  const inviteId = p["i"];
  const inviteSecret = p["s"];
  const port = p["p"];
  const expiresAt = p["e"];
  if (typeof chain !== "string" || chain.length === 0) throw new Error("invite code has no chain");
  if (typeof inviteId !== "string" || inviteId.length === 0) throw new Error("invite code has no invite id");
  if (typeof inviteSecret !== "string" || inviteSecret.length === 0) throw new Error("invite code has no invite secret");
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("invite code has no usable port");
  }
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || expiresAt <= 0) {
    throw new Error("invite code has no expiry");
  }
  const hosts: string[] = [];
  // A listen-all address is not an address: a code carrying nothing else is
  // refused with a reason instead of joining into silence.
  if (Array.isArray(p["h"])) {
    for (const entry of p["h"]) {
      if (typeof entry !== "string" || entry.length === 0) continue;
      if (entry === "0.0.0.0" || entry === "::") continue;
      if (!hosts.includes(entry)) hosts.push(entry);
    }
  }
  if (hosts.length === 0) throw new Error("invite code has no address");
  const head = p["n"];
  const target = typeof head === "number" && Number.isInteger(head) && head >= 0 ? head : undefined;
  return {
    v: 3,
    chain,
    inviteId,
    inviteSecret,
    hosts,
    port,
    expiresAt,
    ...(target === undefined ? {} : { head: target }),
  };
}
