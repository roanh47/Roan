/**
 * What the daemon can tell the app about this device's tailnet.
 *
 * Pure types, no Node imports: the web UI imports this file directly, so
 * the screen and the daemon can never disagree about the shape. Detection
 * itself (running the Tailscale CLI) lives in `tailnet.ts`.
 *
 * Every failure is a named state, never an exception the screen has to
 * guess at: a classmate with no Tailscale, a stopped daemon, a login
 * that expired and a CLI that answered nonsense are four different
 * screens with four different next steps.
 */
export type TailnetState =
  /** Running, and at least one other device is online on the tailnet. */
  | "connected"
  /** Running and signed in, but no other device is online right now. */
  | "connected-no-peers"
  /** Installed, but this device is not signed in to a tailnet. */
  | "needs-login"
  /** Signed in, waiting for a tailnet admin to approve this device. */
  | "needs-machine-auth"
  /** Signed in, but Tailscale is switched off on this device. */
  | "stopped"
  /** Tailscale is still coming up. */
  | "starting"
  /** No Tailscale CLI (or, on Android, no sign of the app) was found. */
  | "not-installed"
  /** The CLI exists but the local Tailscale service did not answer. */
  | "daemon-unreachable"
  /** The CLI exists but this process may not talk to it. */
  | "permission-denied"
  /** The CLI answered, but not with status JSON Roan can read. */
  | "malformed"
  /** The CLI did not answer in time. */
  | "timeout"
  /**
   * No CLI answer, but this device holds a tailnet-range address
   * (100.64.0.0/10): the Tailscale app is very likely connected, Roan
   * just cannot ask it who else is there. The normal state on Android,
   * which has no Tailscale CLI at all.
   */
  | "interface-only"
  /** Something else went wrong; `detail` says what, in one line. */
  | "unknown";

export interface TailnetPeer {
  readonly name: string | null;
  readonly dnsName: string | null;
  readonly os: string | null;
  readonly ips: readonly string[];
  readonly ipv4: string | null;
  readonly online: boolean;
  readonly active: boolean;
  /** The DERP relay region carrying traffic, when not direct. */
  readonly relay: string | null;
  /** A direct path exists (no relay in between). */
  readonly direct: boolean;
  readonly lastSeen: string | null;
}

export interface TailnetSelf {
  readonly name: string | null;
  readonly dnsName: string | null;
  readonly ips: readonly string[];
  readonly ipv4: string | null;
}

export interface TailnetReport {
  readonly state: TailnetState;
  /** `process.platform` of the daemon: win32, darwin, linux, android… */
  readonly platform: string;
  readonly checkedAt: string;
  /** Null when Roan cannot tell (Android without a tailnet address). */
  readonly installed: boolean | null;
  /** Null when Roan cannot tell. */
  readonly loggedIn: boolean | null;
  readonly running: boolean;
  readonly self: TailnetSelf | null;
  readonly tailnetName: string | null;
  readonly magicDns: { readonly enabled: boolean | null; readonly suffix: string | null };
  readonly peers: readonly TailnetPeer[];
  /** False when the peer list is unknown (interface-only), not empty. */
  readonly peersKnown: boolean;
  readonly peersOnline: number;
  readonly peersTotal: number;
  /** A tailnet-range IPv4 on a local interface, when one exists. */
  readonly interfaceIpv4: string | null;
  /** Sign-in link the CLI handed out, when it is waiting for a login. */
  readonly authUrl: string | null;
  /** Tailscale's own health warnings, verbatim and capped. */
  readonly health: readonly string[];
  /** One honest line about the state, for the screen and diagnostics. */
  readonly detail: string;
}

/** The report plus how many online tailnet peers answered as Roan. */
export interface TailnetStatus extends TailnetReport {
  /** Null when there was nobody to ask (no online peers, or unknown). */
  readonly roanPeersReachable: number | null;
}

/** One local network address, as `os.networkInterfaces()` reports it. */
export interface InterfaceAddress {
  readonly address: string;
  readonly family: string;
  readonly internal: boolean;
}
