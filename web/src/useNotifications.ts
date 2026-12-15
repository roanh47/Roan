import { useEffect, useRef } from "react";
import type { ChainSnapshot } from "./chain.js";
import { showNotification } from "./notifications.js";

/**
 * The daemon's newest notify frame becomes an OS notification, once. The
 * stamp is the dedupe: a re-render with the same frame shows nothing, and
 * the focused-window and permission decisions live in notifications.ts.
 */
export function useNotifications(
  notify: ChainSnapshot["notify"],
  onOpenSession: (session: string) => void,
): void {
  const seen = useRef<number>(0);
  const open = useRef(onOpenSession);
  open.current = onOpenSession;
  useEffect(() => {
    if (notify === null || notify.at === seen.current) return;
    seen.current = notify.at;
    void showNotification(notify.frame, (session) => {
      if (session !== undefined) open.current(session);
    });
  }, [notify]);
}
