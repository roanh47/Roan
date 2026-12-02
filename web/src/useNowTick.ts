import { useEffect, useState } from "react";
import type { OpenTurn } from "./chain.js";

/**
 * The dock's clock while a turn is open: the stuck report is a claim about
 * time, and time does not re-render on its own.
 */
export function useNowTick(turn: OpenTurn | null): number {
  const [nowTick, setNowTick] = useState(0);
  useEffect(() => {
    if (turn === null) return;
    const timer = setInterval(() => setNowTick(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [turn?.startId, turn === null]);
  return nowTick;
}
