/**
 * The shell (Tauri / Android) injects this before the bundle runs:
 *   window.__ROAN__ = { socket: "ws://127.0.0.1:6769/ws", node: "roan-pc" }
 *
 * There is no public address and no token here: the daemon listens on loopback
 * on the same device, and the app is the only client. If the daemon moves to a
 * unix socket, the shell proxies it and only this value changes.
 */
interface HostBridge {
  socket?: string;
  node?: string;
}

const host = (globalThis as typeof globalThis & { __ROAN__?: HostBridge }).__ROAN__;
/**
 * Where the daemon is. On the web build that is the server that served this
 * page; in a native shell — desktop or phone — it is the daemon on this device,
 * which every instance runs for itself.
 */
function resolveSocketUrl(fallback: string | undefined): string {
  if (fallback !== undefined) return fallback;
  const { protocol, hostname } = window.location;
  // The native shell (desktop and phone) loads the bundle from tauri.localhost,
  // which is the app itself and serves nothing. The daemon on this device is on
  // loopback, so any page that came out of the shell talks to 127.0.0.1 — never
  // to the shell's own origin.
  if (hostname === "tauri.localhost" || protocol === "tauri:" || protocol === "ipc:") {
    return "ws://127.0.0.1:6769/ws";
  }
  if ((protocol === "http:" || protocol === "https:") && hostname.includes(".")) {
    return `${protocol === "https:" ? "wss" : "ws"}://${window.location.host}/ws`;
  }
  return "ws://127.0.0.1:6769/ws";
}

export const SOCKET_URL = resolveSocketUrl(host?.socket);

function deviceNode(): string {
  if (host?.node) return host.node;
  try {
    const saved = localStorage.getItem("roan.node");
    if (saved) return saved;
    const generated = `device-${Math.random().toString(36).slice(2, 6)}`;
    localStorage.setItem("roan.node", generated);
    return generated;
  } catch {
    return "device";
  }
}

export const NODE = deviceNode();
