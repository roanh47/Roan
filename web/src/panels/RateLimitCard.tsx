import { useCallback, useEffect, useState, type ReactElement } from "react";

import type { ChainClient } from "../chain.js";

/** The per-tool rate limit as the daemon reports it. */
export interface ToolRateLimit {
  limit: number;
  windowSeconds: number;
  burst: number;
}

interface RateLimitReply {
  ok?: boolean;
  error?: string;
  toolRateLimit?: ToolRateLimit;
}

/**
 * The rate-limit knob: how many calls one tool may make per window before
 * the guard refuses. It is a synced setting, so moving it here moves it on
 * every device, and the daemon honours it from the next turn — no restart.
 */
export function RateLimitCard({ client }: { client: ChainClient }): ReactElement {
  const [current, setCurrent] = useState<ToolRateLimit | null>(null);
  const [draft, setDraft] = useState<{ limit: string; windowSeconds: string; burst: string }>({
    limit: "",
    windowSeconds: "",
    burst: "",
  });
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback((): void => {
    void client
      .request<RateLimitReply>("tool_rate_limit")
      .then((answer) => {
        if (answer.toolRateLimit !== undefined) {
          setCurrent(answer.toolRateLimit);
          setDraft({
            limit: String(answer.toolRateLimit.limit),
            windowSeconds: String(answer.toolRateLimit.windowSeconds),
            burst: String(answer.toolRateLimit.burst),
          });
        }
      })
      .catch(() => setNote("the daemon did not answer"));
  }, [client]);

  useEffect(load, [load]);

  function save(): void {
    const limit = Number(draft.limit);
    const windowSeconds = Number(draft.windowSeconds);
    const burst = Number(draft.burst);
    if (![limit, windowSeconds, burst].every((value) => Number.isFinite(value) && value > 0)) {
      setNote("limit, window and burst must all be positive numbers");
      return;
    }
    void client
      .request<RateLimitReply>("tool_rate_limit", { limit, windowSeconds, burst })
      .then((answer) => {
        if (answer.ok === true && answer.toolRateLimit !== undefined) {
          setCurrent(answer.toolRateLimit);
          setNote("saved — applies from the next turn, on every device");
        } else {
          setNote(answer.error ?? "the change did not stick");
        }
      })
      .catch(() => setNote("the change did not stick"));
  }

  const field = (label: string, key: keyof typeof draft): ReactElement => (
    <label>
      {label}
      <input
        className="panel__input"
        inputMode="numeric"
        aria-label={label}
        value={draft[key]}
        onChange={(event) => setDraft((value) => ({ ...value, [key]: event.target.value }))}
      />
    </label>
  );

  return (
    <section aria-label="Tool rate limit">
      <h2 className="panel__title">Rate limit</h2>
      <p className="panel__intro">
        {current === null
          ? "Loading the current limit…"
          : `Each tool may run ${String(current.limit)} times per ${String(current.windowSeconds)} seconds, ` +
            `bursting to ${String(current.burst)}. Past that the call is refused, not queued.`}
      </p>
      {note !== null ? <p className="panel__note" role="status">{note}</p> : null}
      <div className="panel__form">
        {field("Calls per window", "limit")}
        {field("Window (seconds)", "windowSeconds")}
        {field("Burst", "burst")}
        <button type="button" className="panel__cta" onClick={save}>
          Save rate limit
        </button>
      </div>
    </section>
  );
}

export default RateLimitCard;
