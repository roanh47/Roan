/**
 * The setup screen's reading of the daemon's tailnet report: a
 * headline, and the three-step checklist (installed → signed in →
 * another device visible) a classmate with a laptop and a phone
 * walks. Pure functions of the report, so every daemon state has a
 * tested screen state and the component stays a view.
 */

import type {
  TailnetPeer,
  TailnetSelf,
  TailnetState,
  TailnetStatus,
} from "../../src/daemon/tailnet-types.js";
import { safeHttpUrl } from "./deeplinks.js";

export type { TailnetStatus };

export interface TailnetReply {
  readonly ok?: boolean;
  readonly error?: string;
  readonly tailnet?: TailnetStatus;
}

export type ChecklistStatus = "done" | "todo" | "unknown" | "blocked";

export interface ChecklistStep {
  readonly id: "installed" | "signed-in" | "peer-visible";
  readonly title: string;
  readonly status: ChecklistStatus;
  readonly detail: string;
}

export interface TailnetHeadline {
  readonly title: string;
  readonly detail: string;
  readonly tone: "good" | "working" | "attention";
}

export function tailnetHeadline(report: TailnetStatus): TailnetHeadline {
  switch (report.state) {
    case "connected":
      return {
        title: "Connected — your devices can find each other",
        detail:
          report.roanPeersReachable !== null && report.roanPeersReachable > 0
            ? `${String(report.peersOnline)} other device${report.peersOnline === 1 ? "" : "s"} online on your tailnet, and Roan answered on ${String(report.roanPeersReachable)} of them. Sync works from anywhere Tailscale connects.`
            : `${String(report.peersOnline)} other device${report.peersOnline === 1 ? "" : "s"} online on your tailnet. If Roan is open there too, sync happens by itself.`,
        tone: "good",
      };
    case "connected-no-peers":
      return {
        title: "Connected, but your other device is not online",
        detail:
          "This device is on the tailnet. Open Tailscale on your phone or laptop, signed in to the same account, and it should appear here. Until then Roan works on this device and syncs when they meet.",
        tone: "working",
      };
    case "interface-only":
      return {
        title: "Looks connected",
        detail: report.detail,
        tone: "good",
      };
    case "needs-login":
      return {
        title: "Tailscale is installed — now sign in",
        detail:
          "Sign in to Tailscale on this device with the same account as your other device, then check again.",
        tone: "attention",
      };
    case "needs-machine-auth":
      return {
        title: "Waiting for approval",
        detail:
          "This device signed in, but a tailnet admin has to approve it before it joins. If it is your own tailnet, approve it in Tailscale's admin console; if it is a school or family tailnet, ask whoever runs it.",
        tone: "attention",
      };
    case "stopped":
      return {
        title: "Tailscale is switched off",
        detail: "Turn Tailscale on (tray or menu-bar icon, or its app), then check again.",
        tone: "attention",
      };
    case "starting":
      return {
        title: "Tailscale is starting",
        detail: "Give it a few seconds, then check again.",
        tone: "working",
      };
    case "not-installed":
      return {
        title: report.installed === null ? "No tailnet connection seen yet" : "Tailscale is not installed yet",
        detail:
          "Tailscale gives your laptop and phone stable addresses for each other, so Roan syncs at school, at home and in between — with no server of yours in the middle. It is a separate free app with its own account; Roan does not bundle it.",
        tone: "attention",
      };
    case "daemon-unreachable":
      return {
        title: "Tailscale's background service is not answering",
        detail:
          "Open the Tailscale app once (or restart it), make sure it shows Connected, then check again. On Linux that service is tailscaled: sudo systemctl restart tailscaled.",
        tone: "attention",
      };
    case "permission-denied":
      return {
        title: "Roan may not ask Tailscale here",
        detail:
          "Tailscale is present, but this device refuses Roan's status question. Opening the Tailscale app and checking it shows Connected is the manual version of this screen; Roan itself still syncs whenever the devices can reach each other.",
        tone: "attention",
      };
    case "malformed":
      return {
        title: "Tailscale answered, but Roan could not read it",
        detail:
          "That usually means a very old or very new Tailscale. Updating Tailscale and checking again is the fix; Roan sync over the same Wi-Fi works either way.",
        tone: "attention",
      };
    case "timeout":
      return {
        title: "Tailscale did not answer in time",
        detail: "It may be busy connecting. Wait a few seconds and check again.",
        tone: "working",
      };
    case "unknown":
      return { title: "Roan could not work out the Tailscale state", detail: report.detail, tone: "attention" };
  }
}

function installedStep(report: TailnetStatus): ChecklistStep {
  if (report.installed === true) {
    return { id: "installed", title: "Tailscale installed", status: "done", detail: "Found on this device." };
  }
  if (report.installed === null) {
    return {
      id: "installed",
      title: "Tailscale installed",
      status: "unknown",
      detail: "Roan cannot see the Tailscale app on Android; install it from the Play Store if you have not yet.",
    };
  }
  return {
    id: "installed",
    title: "Tailscale installed",
    status: "todo",
    detail: "Install it on this device and on your other device — the steps below are for each system.",
  };
}

function signedInStep(report: TailnetStatus): ChecklistStep {
  if (report.state === "needs-machine-auth") {
    return {
      id: "signed-in",
      title: "Signed in to the same account",
      status: "blocked",
      detail: "Signed in, but waiting for a tailnet admin to approve this device.",
    };
  }
  if (report.loggedIn === true) {
    return {
      id: "signed-in",
      title: "Signed in to the same account",
      status: "done",
      detail:
        report.tailnetName === null
          ? "Signed in. Your other device must use the same account."
          : `Signed in to ${report.tailnetName}. Your other device must use the same account.`,
    };
  }
  if (report.loggedIn === false) {
    return {
      id: "signed-in",
      title: "Signed in to the same account",
      status: "todo",
      detail: "Sign in here, and on your other device with the same account.",
    };
  }
  return {
    id: "signed-in",
    title: "Signed in to the same account",
    status: report.installed === false ? "todo" : "unknown",
    detail:
      report.installed === false
        ? "After installing, sign in on both devices with one account."
        : "Roan cannot tell from here; the Tailscale app shows whether you are signed in.",
  };
}

function peerStep(report: TailnetStatus): ChecklistStep {
  const title = "Another device visible";
  if (!report.peersKnown) {
    return {
      id: "peer-visible",
      title,
      status: report.state === "interface-only" ? "unknown" : "todo",
      detail:
        report.state === "interface-only"
          ? "Roan cannot list tailnet devices from this device; check Settings → Sync to see whether your other device is live."
          : "Once both devices are signed in and connected, the other one appears here.",
    };
  }
  if (report.peersOnline > 0) {
    const names = report.peers
      .filter((peer) => peer.online)
      .map((peer) => peer.name ?? peer.dnsName ?? peer.ipv4 ?? "a device")
      .join(", ");
    return {
      id: "peer-visible",
      title,
      status: "done",
      detail:
        report.roanPeersReachable !== null && report.roanPeersReachable > 0
          ? `Online: ${names}. Roan answered there too, so sync is live.`
          : `Online: ${names}. Open Roan there and sync happens by itself.`,
    };
  }
  return {
    id: "peer-visible",
    title,
    status: "todo",
    detail:
      report.peersTotal > 0
        ? "Your other device is on the tailnet but offline right now — wake it and open Tailscale there."
        : "No other device is on this tailnet yet. Install Tailscale on your phone or laptop and sign in with the same account.",
  };
}

/** The checklist, in the order a first setup walks it. */
export function tailnetChecklist(report: TailnetStatus): readonly ChecklistStep[] {
  return [installedStep(report), signedInStep(report), peerStep(report)];
}

const TAILNET_STATES: readonly TailnetState[] = [
  "connected", "connected-no-peers", "needs-login", "needs-machine-auth",
  "stopped", "starting", "not-installed", "daemon-unreachable",
  "permission-denied", "malformed", "timeout", "interface-only", "unknown",
];

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOrNull(value: unknown, max = 500): string | null {
  return typeof value === "string" && value.length > 0 ? value.slice(0, max) : null;
}

function boolOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

function parseSelf(value: unknown): TailnetSelf | null {
  const entry = record(value);
  if (entry === null) return null;
  return {
    name: textOrNull(entry["name"], 200),
    dnsName: textOrNull(entry["dnsName"], 255),
    ips: Array.isArray(entry["ips"])
      ? entry["ips"].filter((ip): ip is string => typeof ip === "string").slice(0, 32)
      : [],
    ipv4: textOrNull(entry["ipv4"], 64),
  };
}

function parsePeer(value: unknown): TailnetPeer | null {
  const entry = record(value);
  if (entry === null) return null;
  const self = parseSelf(entry);
  return {
    name: self?.name ?? null,
    dnsName: self?.dnsName ?? null,
    os: textOrNull(entry["os"], 100),
    ips: self?.ips ?? [],
    ipv4: self?.ipv4 ?? null,
    online: entry["online"] === true,
    active: entry["active"] === true,
    relay: textOrNull(entry["relay"], 100),
    direct: entry["direct"] === true,
    lastSeen: textOrNull(entry["lastSeen"], 100),
  };
}

/**
 * The daemon's tailnet reply, validated before it renders (round 9
 * fuzz/chaos): the card used to trust the cast, so a malformed reply
 * (peers not a list, magicDns null, a `javascript:` auth URL) crashed
 * the screen or armed a dangerous link. Null means "not a report".
 */
export function parseTailnetStatus(value: unknown): TailnetStatus | null {
  const entry = record(value);
  if (entry === null) return null;
  const state = TAILNET_STATES.includes(entry["state"] as TailnetState)
    ? (entry["state"] as TailnetState)
    : "unknown";
  const magicDns = record(entry["magicDns"]);
  const peers: TailnetPeer[] = [];
  if (Array.isArray(entry["peers"])) {
    for (const raw of entry["peers"].slice(0, 1_000)) {
      const peer = parsePeer(raw);
      if (peer !== null) peers.push(peer);
    }
  }
  const reachable = entry["roanPeersReachable"];
  return {
    state,
    platform: textOrNull(entry["platform"], 100) ?? "unknown",
    checkedAt: textOrNull(entry["checkedAt"], 100) ?? "",
    installed: boolOrNull(entry["installed"]),
    loggedIn: boolOrNull(entry["loggedIn"]),
    running: entry["running"] === true,
    self: parseSelf(entry["self"]),
    tailnetName: textOrNull(entry["tailnetName"], 255),
    magicDns: {
      enabled: boolOrNull(magicDns?.["enabled"]),
      suffix: textOrNull(magicDns?.["suffix"], 255),
    },
    peers,
    peersKnown: entry["peersKnown"] === true,
    peersOnline: count(entry["peersOnline"]),
    peersTotal: count(entry["peersTotal"]),
    interfaceIpv4: textOrNull(entry["interfaceIpv4"], 64),
    // Only an http(s) sign-in page may become a link.
    authUrl: safeHttpUrl(entry["authUrl"]),
    health: Array.isArray(entry["health"])
      ? entry["health"]
          .filter((line): line is string => typeof line === "string")
          .slice(0, 20)
          .map((line) => line.slice(0, 500))
      : [],
    detail: textOrNull(entry["detail"], 2_000) ?? "",
    roanPeersReachable:
      typeof reachable === "number" && Number.isInteger(reachable) && reachable >= 0
        ? reachable
        : null,
  };
}
