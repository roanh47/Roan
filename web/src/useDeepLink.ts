import { useEffect, useRef } from "react";
import { linkFromLocation, linkFromRaw, type AppLink } from "./deeplinks.js";
import { SETTINGS_ROWS, type SettingsPage } from "./settings.js";
import { runsInApp } from "./update.js";

interface DeepLinkHandlers {
  onOpenSettings: (page: SettingsPage) => void;
  onSelectSession: (id: string) => void;
  onChatDraft: (text: string, session: string | undefined) => void;
  onJoinCode: (code: string) => void;
  onNotice: (text: string) => void;
  /**
   * Android parks an incoming link in a one-slot inbox next to the home
   * (the share-sheet pattern); this pulls it, exactly once. Absent on
   * desktop, where the shell hands the link over directly.
   */
  pullParkedLink?: () => Promise<string>;
  /**
   * Forwarded links from a second copy of the app, through the daemon
   * (single-instance): subscribe, get an unsubscribe. A null link is a
   * plain relaunch — focus only.
   */
  subscribeForwarded?: (listener: (link: string | null) => void) => () => void;
}

/**
 * A deep link opens a conversation, a settings page, a chat draft, or
 * pre-fills a join code. It can arrive four ways, all routed the same:
 * the page URL (`?link=` / `#roan://`, cleaned after it runs so a refresh
 * does not repeat it), the desktop shell (a `roan-deep-link` event, plus
 * `take_deep_link` for the link that cold-started the app), the Android
 * inbox, and a window event the Android activity dispatches. The same
 * link twice in a row is one action: shells are generous with repeats.
 */
export function useDeepLink(handlers: DeepLinkHandlers): void {
  const current = useRef(handlers);
  current.current = handlers;
  const last = useRef<string>("");

  useEffect(() => {
    const act = (action: AppLink): void => {
      const h = current.current;
      if (action.kind === "invalid") {
        h.onNotice(action.reason);
      } else if (action.kind === "settings") {
        const known = SETTINGS_ROWS.some(([page]) => page === action.page);
        if (known) h.onOpenSettings(action.page as SettingsPage);
        else h.onNotice(`this Roan link points at an unknown settings page: ${action.page}`);
      } else if (action.kind === "session") {
        h.onSelectSession(action.session);
      } else if (action.kind === "chat") {
        h.onChatDraft(action.text, action.session);
      } else {
        h.onJoinCode(action.code);
        h.onNotice("Join code filled in — press Join to adopt the chain.");
      }
    };
    const actRaw = (raw: string): void => {
      const text = raw.trim();
      if (text.length === 0 || text === last.current) return;
      last.current = text;
      act(linkFromRaw(text));
    };

    // A forwarded link means the owner clicked while this window was
    // already open: bring it forward, then route the link. Focus is
    // best-effort — the shell may not grant it, the link still lands.
    const focusWindow = (): void => {
      if (!runsInApp()) return;
      void (async () => {
        try {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          const window_ = getCurrentWindow();
          await window_.unminimize();
          await window_.show();
          await window_.setFocus();
        } catch {
          /* focus refused; the routed link is the important half */
        }
      })();
    };

    const fromUrl = linkFromLocation(window.location.search, window.location.hash);
    if (fromUrl !== null) {
      window.history.replaceState(null, "", window.location.pathname);
      act(fromUrl);
    }

    const onWindowEvent = (event: Event): void => {
      const detail = (event as CustomEvent<{ link?: unknown }>).detail;
      if (typeof detail?.link === "string") actRaw(detail.link);
    };
    window.addEventListener("roan-deep-link", onWindowEvent);

    let unlisten: (() => void) | null = null;
    if (runsInApp()) {
      void (async () => {
        try {
          const { listen } = await import("@tauri-apps/api/event");
          unlisten = await listen<string>("roan-deep-link", (event) => actRaw(event.payload));
          const { invoke } = await import("@tauri-apps/api/core");
          const parked = await invoke<string | null>("take_deep_link");
          if (typeof parked === "string") actRaw(parked);
        } catch {
          /* a shell without the command: the URL and inbox paths still work */
        }
      })();
    }

    const pull = (): void => {
      const pullParked = current.current.pullParkedLink;
      if (pullParked === undefined) return;
      void pullParked()
        .then((link) => actRaw(link))
        .catch(() => undefined);
    };
    pull();
    document.addEventListener("visibilitychange", pull);

    const unsubscribeForwarded = current.current.subscribeForwarded?.((link) => {
      focusWindow();
      if (link !== null) actRaw(link);
    });

    return () => {
      window.removeEventListener("roan-deep-link", onWindowEvent);
      document.removeEventListener("visibilitychange", pull);
      unlisten?.();
      unsubscribeForwarded?.();
    };
  }, []);
}
