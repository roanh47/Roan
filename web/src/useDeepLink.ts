import { useEffect } from "react";
import { linkFromLocation, type AppLink } from "./deeplinks.js";
import { SETTINGS_ROWS, type SettingsPage } from "./settings.js";

interface DeepLinkHandlers {
  onOpenSettings: (page: SettingsPage) => void;
  onSelectSession: (id: string) => void;
  onChatDraft: (text: string, session: string | undefined) => void;
  onJoinCode: (code: string) => void;
  onNotice: (text: string) => void;
}

/**
 * A deep link opens a conversation, a settings page or a chat draft. The OS
 * hands links to native shells; the web shell also accepts one from the URL so
 * a QR code, a note or a test can use the same shapes. The URL is cleaned after
 * it runs, so a refresh does not repeat the action.
 */
export function useDeepLink({
  onOpenSettings,
  onSelectSession,
  onChatDraft,
  onJoinCode,
  onNotice,
}: DeepLinkHandlers): void {
  useEffect(() => {
    const action: AppLink | null = linkFromLocation(window.location.search, window.location.hash);
    if (action === null) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (action.kind === "invalid") {
      onNotice(action.reason);
    } else if (action.kind === "settings") {
      const known = SETTINGS_ROWS.some(([page]) => page === action.page);
      if (known) onOpenSettings(action.page as SettingsPage);
      else onNotice(`this Roan link points at an unknown settings page: ${action.page}`);
    } else if (action.kind === "session") {
      onSelectSession(action.session);
    } else if (action.kind === "chat") {
      onChatDraft(action.text, action.session);
    } else {
      onJoinCode(action.code);
      onNotice("Join code filled in — press Join to adopt the chain.");
    }
  }, []);
}
