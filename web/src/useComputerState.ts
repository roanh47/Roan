import { useCallback, useEffect, useState } from "react";
import type { ChainClient } from "./chain.js";

/**
 * Computer use on this device, as the daemon reports it: whether this
 * device can be controlled at all, whether the open conversation holds a
 * live grant, and when that grant runs out. One hook for the settings
 * page and the in-chat bar, so both read the same truth the same way.
 */
export interface ComputerState {
  ok?: boolean;
  available?: boolean;
  reason?: string | null;
  allowed?: boolean;
  expiresAt?: number | null;
  error?: string;
}

export type ComputerKind = "computer_state" | "computer_allow" | "computer_stop";

export function minutesLeft(expiresAt: number | null | undefined, now: number): number {
  if (typeof expiresAt !== "number") return 0;
  return Math.max(0, Math.ceil((expiresAt - now) / 60_000));
}

/**
 * Polls `computer_state` for one conversation and offers the two writes.
 * Polling, not a push frame: a grant can expire on its own, and the bar
 * must notice without anyone touching anything. Five seconds keeps the
 * bar honest; the settings page used fifteen and was the only reader.
 */
export function useComputerState(
  client: ChainClient,
  session: string | null,
): {
  state: ComputerState | null;
  now: number;
  ask: (kind: ComputerKind, data?: Record<string, unknown>) => void;
} {
  const [state, setState] = useState<ComputerState | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const ask = useCallback(
    (kind: ComputerKind, data: Record<string, unknown> = {}): void => {
      if (session === null) return;
      void client
        .request<ComputerState>(kind, { session, ...data })
        .then((answer) => {
          setState(answer);
          setNow(Date.now());
        })
        .catch(() => setState({ ok: false, error: "could not reach this device's Roan" }));
    },
    [client, session],
  );

  useEffect(() => {
    setState(null);
    ask("computer_state");
    const timer = setInterval(() => ask("computer_state"), 5_000);
    return () => clearInterval(timer);
  }, [ask]);

  return { state, now, ask };
}
