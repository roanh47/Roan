import { useEffect, useState } from "react";
import type { ChainClient, EffortLevel } from "./chain.js";

/**
 * Thinking effort lives in the config, so it is asked once and then saved
 * through the same frame Settings uses.
 */
export function useEffort(
  client: ChainClient,
  chain: string | null,
): [EffortLevel | null, () => void] {
  const [effort, setEffortLevel] = useState<EffortLevel | null>(null);

  useEffect(() => {
    if (chain === null) return;
    let live = true;
    void client
      .request<{ effort?: string }>("effort")
      .then((answer) => {
        if (live && (answer.effort === "low" || answer.effort === "normal" || answer.effort === "high")) {
          setEffortLevel(answer.effort);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [chain]);

  function refreshEffort(): void {
    void client
      .request<{ effort?: string }>("effort")
      .then((answer) => {
        if (answer.effort === "low" || answer.effort === "normal" || answer.effort === "high") {
          setEffortLevel(answer.effort);
        }
      })
      .catch(() => {});
  }

  return [effort, refreshEffort];
}
