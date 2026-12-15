/**
 * The setup screen's reading of the daemon's tailnet report: a
 * headline, and the three-step checklist (installed → signed in →
 * another device visible) a classmate with a laptop and a phone
 * walks. Pure functions of the report, so every daemon state has a
 * tested screen state and the component stays a view.
 */

import type { TailnetStatus } from "../../src/daemon/tailnet-types.js";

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
