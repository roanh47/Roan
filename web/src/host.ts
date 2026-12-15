/**
 * The shell (Tauri / Android) injects this before the bundle runs, or the
 * daemon injects it into the page it serves this device's browser:
 *   window.__ROAN__ = { socket: "ws://127.0.0.1:6769/ws", node: "roan-pc",
 *                       controlToken: "<this device's credential>" }
 *
 * The control token is per-device identity material (secrets/control-token
 * on the daemon): the socket refuses anyone who does not present it. A
 * tailnet browser is served the page without it; there the owner pairs
 * with a one-time code (`?pair=…`, see pairing.ts) or pastes a link
 * carrying `?control=…` once, and the value is stripped from the
 * address and kept for the tab session only — never in local storage,
 * never synced.
 */
interface HostBridge {
  socket?: string;
  node?: string;
  controlToken?: string;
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

/**
 * An HTTP route on the same daemon the socket talks to (`/log` beside
 * `/ws`). Deriving it from the page origin breaks in the native shell,
 * whose origin is tauri.localhost and serves nothing; the socket address
 * is the one place that already knows where this device's daemon is.
 */
export function daemonHttpUrlFor(socketUrl: string, path: string): string {
  const url = new URL(socketUrl);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = path.startsWith("/") ? path : `/${path}`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function daemonHttpUrl(path: string): string {
  return daemonHttpUrlFor(SOCKET_URL, path);
}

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

const TOKEN_KEY = "roan.controlToken";

function initialControlToken(): string | null {
  if (typeof host?.controlToken === "string" && host.controlToken.length > 0) {
    return host.controlToken;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const pasted = params.get("control");
    if (pasted !== null && pasted.length > 0) {
      sessionStorage.setItem(TOKEN_KEY, pasted);
      params.delete("control");
      const query = params.toString();
      window.history.replaceState(
        null,
        "",
        window.location.pathname + (query.length > 0 ? `?${query}` : "") + window.location.hash,
      );
      return pasted;
    }
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/** This device's control credential, when the shell or page handed it over. */
export const CONTROL_TOKEN: string | null = initialControlToken();

/** Keep a paired credential for this tab session, like a pasted one. */
export function rememberControlToken(token: string): void {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Session storage refused; the token still works until reload.
  }
}

/**
 * The shell may hand the credential over after the bundle started (it
 * reads the file while the daemon is still coming up). Listen for it so
 * the client can reconnect with it instead of waiting for a reload.
 */
export function watchControlToken(onToken: (token: string) => void): () => void {
  const listener = (event: Event): void => {
    const detail = (event as CustomEvent<{ token?: unknown }>).detail;
    if (typeof detail?.token === "string" && detail.token.length > 0) onToken(detail.token);
  };
  window.addEventListener("roan-control-token", listener);
  return () => window.removeEventListener("roan-control-token", listener);
}
