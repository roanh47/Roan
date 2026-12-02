import { useEffect } from "react";

interface GlobalKeyHandlers {
  onNewChat: () => void;
  onOpenSettings: () => void;
  onShortcuts: () => void;
}

/** The global keys: the palette owns Ctrl/Cmd-K, the rest are one-tap jumps. */
export function useGlobalKeys({ onNewChat, onOpenSettings, onShortcuts }: GlobalKeyHandlers): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        onNewChat();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === ",") {
        event.preventDefault();
        onOpenSettings();
        return;
      }
      if (event.key === "?" && !typing) {
        event.preventDefault();
        onShortcuts();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
}
