/**
 * Reading `tailscale status --json` defensively.
 *
 * Every field is `unknown` until narrowed: a future Tailscale may
 * reshape its status, an old one may lack half of it, and neither may
 * crash the setup screen. The only throw is "this was not a status
 * object at all", which the detector names `malformed`.
 */

import type { InterfaceAddress, TailnetPeer, TailnetReport, TailnetSelf, TailnetState } from "./tailnet-types.js";

const MAX_PEERS = 64;
const MAX_TEXT = 200;

function rec(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\.$/, "");
  return trimmed.length === 0 ? null : trimmed.slice(0, MAX_TEXT);
}

function flag(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function addresses(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length <= 64).slice(0, 8);
}

function firstV4(ips: readonly string[]): string | null {
  return ips.find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) ?? null;
}

/** Tailscale hands out 100.64.0.0/10; an address there is its fingerprint. */
export function isTailnetIpv4(address: string): boolean {
  const match = /^100\.(\d+)\.\d+\.\d+$/.exec(address);
  if (match === null) return false;
  const second = Number(match[1]);
  return second >= 64 && second <= 127;
}

export function tailnetInterfaceIpv4(
  interfaces: Readonly<Record<string, readonly InterfaceAddress[] | undefined>>,
): string | null {
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (!entry.internal && entry.family === "IPv4" && isTailnetIpv4(entry.address)) return entry.address;
    }
  }
  return null;
}

function parsePeer(value: unknown): TailnetPeer | null {
  const peer = rec(value);
  if (peer === null) return null;
  const ips = addresses(peer["TailscaleIPs"]);
  const curAddr = text(peer["CurAddr"]);
  return {
    name: text(peer["HostName"]),
    dnsName: text(peer["DNSName"]),
    os: text(peer["OS"]),
    ips,
    ipv4: firstV4(ips),
    online: peer["Online"] === true,
    active: peer["Active"] === true,
    relay: text(peer["Relay"]),
    direct: curAddr !== null,
    lastSeen: text(peer["LastSeen"]),
  };
}

function parseSelf(value: unknown, fallbackIps: readonly string[]): TailnetSelf | null {
  const self = rec(value);
  const ips = self === null ? [...fallbackIps] : addresses(self["TailscaleIPs"]);
  if (self === null && ips.length === 0) return null;
  return {
    name: self === null ? null : text(self["HostName"]),
    dnsName: self === null ? null : text(self["DNSName"]),
    ips,
    ipv4: firstV4(ips),
  };
}

/** Only Tailscale's own sign-in links are ever handed to the screen. */
function authUrl(value: unknown): string | null {
  const raw = text(value);
  if (raw === null) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname.endsWith("tailscale.com") ? raw : null;
  } catch {
    return null;
  }
}

export const TAILNET_DETAIL: Record<TailnetState, string> = {
  connected: "Tailscale is connected and another device is online on your tailnet.",
  "connected-no-peers": "Tailscale is connected, but no other device is online on your tailnet right now.",
  "needs-login": "Tailscale is installed but this device is not signed in.",
  "needs-machine-auth": "This device is signed in but waiting for a tailnet admin to approve it.",
  stopped: "Tailscale is signed in but switched off on this device.",
  starting: "Tailscale is still starting.",
  "not-installed": "Roan could not find Tailscale on this device.",
  "daemon-unreachable": "The Tailscale app is here, but its background service did not answer.",
  "permission-denied": "Roan is not allowed to ask Tailscale for its status on this device.",
  malformed: "Tailscale answered, but Roan could not read its status.",
  timeout: "Tailscale did not answer in time.",
  "interface-only":
    "This device holds a tailnet address, so the Tailscale app is very likely connected; Roan cannot list the other devices from here.",
  unknown: "Roan could not work out this device's Tailscale state.",
};

export function baseTailnetReport(platform: string, now: Date, interfaceIpv4: string | null): TailnetReport {
  return {
    state: "unknown",
    platform,
    checkedAt: now.toISOString(),
    installed: null,
    loggedIn: null,
    running: false,
    self: null,
    tailnetName: null,
    magicDns: { enabled: null, suffix: null },
    peers: [],
    peersKnown: false,
    peersOnline: 0,
    peersTotal: 0,
    interfaceIpv4,
    authUrl: null,
    health: [],
    detail: TAILNET_DETAIL.unknown,
  };
}

/**
 * Reads one `tailscale status --json` answer. Throws only when the
 * answer is not a status object at all — the caller names that
 * `malformed`; every field inside is optional and narrowed.
 */
export function parseTailscaleStatus(
  stdout: string,
  options: { platform?: string; now?: Date; interfaceIpv4?: string | null } = {},
): TailnetReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout) as unknown;
  } catch {
    throw new Error("tailscale status was not JSON");
  }
  const status = rec(parsed);
  if (status === null) throw new Error("tailscale status was not an object");
  const backend = text(status["BackendState"]);
  const self = parseSelf(status["Self"], addresses(status["TailscaleIPs"]));
  const peerMap = rec(status["Peer"]) ?? {};
  const peers = Object.values(peerMap)
    .map(parsePeer)
    .filter((peer): peer is TailnetPeer => peer !== null)
    .sort((a, b) => Number(b.online) - Number(a.online) || (a.name ?? "").localeCompare(b.name ?? ""))
    .slice(0, MAX_PEERS);
  const peersOnline = peers.filter((peer) => peer.online).length;
  const tailnet = rec(status["CurrentTailnet"]);
  const health = Array.isArray(status["Health"])
    ? status["Health"].map(text).filter((line): line is string => line !== null).slice(0, 5)
    : [];
  const signedIn =
    status["HaveNodeKey"] === true || self !== null || tailnet !== null;
  let state: TailnetState;
  let loggedIn: boolean | null;
  let running = false;
  switch (backend) {
    case "Running":
      running = true;
      loggedIn = true;
      state = peersOnline > 0 ? "connected" : "connected-no-peers";
      break;
    case "NeedsLogin":
      loggedIn = false;
      state = "needs-login";
      break;
    case "NeedsMachineAuth":
      loggedIn = true;
      state = "needs-machine-auth";
      break;
    case "Stopped":
      loggedIn = signedIn;
      state = "stopped";
      break;
    case "Starting":
      loggedIn = signedIn ? true : null;
      state = "starting";
      break;
    default:
      // No BackendState Roan knows (older/newer CLI): trust the shape.
      running = self !== null && self.ipv4 !== null;
      loggedIn = signedIn ? true : null;
      state = running ? (peersOnline > 0 ? "connected" : "connected-no-peers") : "unknown";
      break;
  }
  return {
    ...baseTailnetReport(options.platform ?? process.platform, options.now ?? new Date(), options.interfaceIpv4 ?? null),
    state,
    installed: true,
    loggedIn,
    running,
    self,
    tailnetName: tailnet === null ? null : text(tailnet["Name"]),
    magicDns: {
      enabled: tailnet === null ? null : flag(tailnet["MagicDNSEnabled"]),
      suffix: (tailnet === null ? null : text(tailnet["MagicDNSSuffix"])) ?? text(status["MagicDNSSuffix"]),
    },
    peers,
    peersKnown: true,
    peersOnline,
    peersTotal: peers.length,
    authUrl: authUrl(status["AuthURL"]),
    health,
    detail: TAILNET_DETAIL[state],
  };
}
