import { useEffect, useState } from "react";
import type { ChainClient, EffortLevel } from "./chain.js";

/**
 * Thinking effort lives in the config, so it is asked once and then saved
 * through the same frame Settings uses. The composer pill (M17), the
 * titlebar mark and the model sheet all read this one value, so changing
 * it in one place is changing it everywhere.
 */
export function useEffort(
  client: ChainClient,
  chain: string | null,
): [EffortLevel | null, () => void, (level: EffortLevel) => void] {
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

  /** Saves a new level at once; a refusal puts the old one back. */
  function setEffort(level: EffortLevel): void {
    const previous = effort;
    setEffortLevel(level);
    void client
      .request<{ ok?: boolean }>("effort", { effort: level })
      .then((answer) => {
        if (answer.ok !== true) setEffortLevel(previous);
      })
      .catch(() => setEffortLevel(previous));
  }

  return [effort, refreshEffort, setEffort];
}
