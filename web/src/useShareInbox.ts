import { useEffect } from "react";
import type { ChainClient } from "./chain.js";

/**
 * The share inbox is one slot: ask whenever the app becomes visible, and the
 * daemon hands the text over exactly once.
 */
export function useShareInbox(
  client: ChainClient,
  onShared: (shared: { text: string; at: number }) => void,
): void {
  useEffect(() => {
    const pull = (): void => {
      void client
        .request<{ ok?: boolean; text?: string }>("take_shared", {})
        .then((answer) => {
          if (typeof answer.text === "string" && answer.text.trim().length > 0) {
            onShared({ text: answer.text, at: Date.now() });
          }
        })
        .catch(() => {
          /* not shared from, or the daemon is not up yet */
        });
    };
    pull();
    document.addEventListener("visibilitychange", pull);
    return () => document.removeEventListener("visibilitychange", pull);
  }, [client]);
}
