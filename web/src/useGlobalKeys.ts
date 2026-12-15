import { useEffect } from "react";

export interface GlobalKeyHandlers {
  onNewChat: () => void;
  onOpenSettings: () => void;
  onShortcuts: () => void;
  onFocusComposer?: () => void;
  onStopTurn?: () => void;
  onRegenerate?: () => void;
  onNextSession?: () => void;
  onPrevSession?: () => void;
  onModelPicker?: () => void;
  onToggleSidebar?: () => void;
  onFindInChat?: () => void;
}

/**
 * The global keys: the palette owns Ctrl/Cmd-K, the rest are one-tap jumps.
 *
 * Every binding but `?` carries Ctrl/Cmd, so none of them can fire while
 * the owner is simply typing — a plain letter in the composer is text,
 * never a command. The modifier bindings do work from inside the composer
 * (stop and regenerate are most wanted mid-thought), which is the usual
 * app convention; `?` alone opens help only outside a text field, where
 * it would otherwise be a question mark in a message.
 *
 *   Ctrl/Cmd N          new chat            Ctrl/Cmd /        focus composer
 *   Ctrl/Cmd ,          settings            Ctrl/Cmd .        stop the turn
 *   Ctrl/Cmd Shift R    regenerate          Ctrl/Cmd Shift M  model picker
 *   Ctrl/Cmd B          toggle sidebar      Ctrl/Cmd F        find in chats
 *   Ctrl/Cmd Alt ↑/↓    previous/next chat  ?                 shortcuts help
 */
export function useGlobalKeys(handlers: GlobalKeyHandlers): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const run = (handler: (() => void) | undefined): boolean => {
        if (handler === undefined) return false;
        event.preventDefault();
        handler();
        return true;
      };

      if (mod && !event.altKey && !event.shiftKey && key === "n") {
        if (run(handlers.onNewChat)) return;
      }
      if (mod && !event.altKey && event.key === ",") {
        if (run(handlers.onOpenSettings)) return;
      }
      if (mod && !event.altKey && event.key === "/") {
        if (run(handlers.onFocusComposer)) return;
      }
      if (mod && !event.altKey && event.key === ".") {
        if (run(handlers.onStopTurn)) return;
      }
      if (mod && event.shiftKey && key === "r" && !event.repeat) {
        if (run(handlers.onRegenerate)) return;
      }
      if (mod && event.shiftKey && key === "m") {
        if (run(handlers.onModelPicker)) return;
      }
      if (mod && !event.altKey && !event.shiftKey && key === "b") {
        if (run(handlers.onToggleSidebar)) return;
      }
      if (mod && !event.altKey && !event.shiftKey && key === "f") {
        if (run(handlers.onFindInChat)) return;
      }
      if (mod && event.altKey && event.key === "ArrowDown") {
        if (run(handlers.onNextSession)) return;
      }
      if (mod && event.altKey && event.key === "ArrowUp") {
        if (run(handlers.onPrevSession)) return;
      }
      if (event.key === "?" && !typing && !mod) {
        run(handlers.onShortcuts);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
}
