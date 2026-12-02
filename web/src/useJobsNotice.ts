import { useRef, useEffect } from "react";
import type { ChainSnapshot } from "./chain.js";

/**
 * A background job that ended is news for the owner too, not only for the next
 * turn's prompt: the daemon pushes the same list it tells the model.
 */
export function useJobsNotice(
  finished: ChainSnapshot["jobsFinished"],
  onNotice: (text: string) => void,
): void {
  const jobsNotice = useRef<number>(0);
  useEffect(() => {
    if (finished === null || finished.at === jobsNotice.current) return;
    jobsNotice.current = finished.at;
    if (finished.jobs.length === 0) return;
    const first = finished.jobs[0];
    const summary =
      finished.jobs.length === 1 && first !== undefined
        ? `Background job ${String(first.id)} ${first.status === "failed" ? "failed" : "finished"}: ${first.command}`
        : `${String(finished.jobs.length)} background jobs finished`;
    onNotice(summary);
  }, [finished]);
}
