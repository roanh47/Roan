import { runsInApp } from "./update.js";
import type { NotifyFrame } from "./chain.js";

/**
 * Turning the daemon's `notify` frame into an OS notification.
 *
 * Two delivery paths, because neither covers every shell: in the desktop
 * app the shell shows it (a Tauri command that shells out to notify-send,
 * osascript or a Windows toast — the webviews' own Notification support is
 * patchy, and macOS WKWebView has none); in a plain browser the Notification
 * API does, when the owner granted permission. The daemon already applied
 * the synced on/off switch before sending the frame, so what is decided
 * here is only whether this screen is already looking at the app — a
 * notification for the window you are staring at is noise.
 */

export type NotifyOutcome = "shown" | "focused" | "no-permission" | "unsupported" | "failed";

export interface NotifyEnv {
  /** True in the Tauri shell, where the native command exists. */
  readonly inApp: boolean;
  /** Whether the owner is looking at this window right now. */
  readonly focused: boolean;
  /** Notification permission, or null where the API does not exist. */
  readonly permission: NotificationPermission | null;
  /** The shell path. Resolves false when the OS refused or has no tool. */
  readonly native: (title: string, body: string) => Promise<boolean>;
  /** The browser path. */
  readonly web: (title: string, body: string, onClick: () => void) => void;
}

function browserEnv(): NotifyEnv {
  const api = typeof Notification === "undefined" ? null : Notification;
  return {
    inApp: runsInApp(),
    focused: typeof document !== "undefined" && !document.hidden && document.hasFocus(),
    permission: api === null ? null : api.permission,
    native: async (title, body) => {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("notify", { title, body });
        return true;
      } catch {
        return false;
      }
    },
    web: (title, body, onClick) => {
      const shown = new Notification(title, { body, tag: "roan" });
      shown.onclick = () => {
        window.focus();
        onClick();
        shown.close();
      };
    },
  };
}

/**
 * Show one notification, or say why not. Pure apart from the injected env,
 * so the decision table is testable without a browser or a shell.
 */
export async function showNotification(
  frame: NotifyFrame,
  onOpen: (session: string | undefined) => void,
  env: NotifyEnv = browserEnv(),
): Promise<NotifyOutcome> {
  if (env.focused) return "focused";
  if (env.inApp) {
    return (await env.native(frame.title, frame.body)) ? "shown" : "failed";
  }
  if (env.permission === null) return "unsupported";
  if (env.permission !== "granted") return "no-permission";
  try {
    env.web(frame.title, frame.body, () => onOpen(frame.session));
    return "shown";
  } catch {
    return "failed";
  }
}

/**
 * Ask the browser for notification permission. Called from the settings
 * toggle — a user gesture — never on load. In the app there is nothing to
 * ask: the shell's command needs no web permission, and the OS may still
 * refuse, which the toggle's note says honestly.
 */
export async function requestNotifyPermission(): Promise<NotificationPermission | "app" | "unsupported"> {
  if (runsInApp()) return "app";
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission !== "default") return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/** What the settings toggle can say about permission on this screen. */
export function notifyPermissionNote(): string | null {
  if (runsInApp()) return null;
  if (typeof Notification === "undefined") {
    return "This browser has no notifications; the app can still show them.";
  }
  if (Notification.permission === "denied") {
    return "This browser blocked notifications for Roan; allow them in the browser's site settings.";
  }
  return null;
}
