import type { ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { minutesLeft, useComputerState } from "../useComputerState.js";

/**
 * Computer use: letting Roan move the mouse and type on this device.
 *
 * It is off until you allow it, it is allowed for one conversation at a time,
 * and it switches itself off after a few minutes. Stop takes it back at once.
 */
const DURATIONS: readonly number[] = [5, 10, 30];

export function ComputerUsePanel({
  client,
  session,
  sessionTitle,
}: {
  client: ChainClient;
  session: string | null;
  sessionTitle: string;
}): ReactElement {
  const { state, now, ask } = useComputerState(client, session);

  const allowed = state?.allowed === true;
  const left = minutesLeft(state?.expiresAt, now);

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Computer use</h2>
      </header>
      <p className="panel__sub">
        Roan looks at a device's screen and uses its mouse and keyboard. You allow it for one chat, for a few
        minutes, from any of your devices; it switches off by itself.
      </p>

      {session === null ? <p className="panel__status" role="status">Open a chat first.</p> : null}
      {state === null && session !== null ? <p className="panel__sub">Checking…</p> : null}
      {state !== null && state.ok !== true ? (
        <p className="panel__status" role="status">{state.error ?? "could not read the state"}</p>
      ) : null}

      {state?.ok === true && state.available !== true ? (
        <p className="panel__status" role="status">{state.reason ?? "This device cannot be controlled."}</p>
      ) : null}

      {state?.ok === true && state.available === true ? (
        <div className="panel__form">
          <span className="panel__path">{sessionTitle}</span>
          <span className="panel__sub" role="status">
            {allowed
              ? `Allowed for this chat — ${String(left)} ${left === 1 ? "minute" : "minutes"} left.`
              : "Not allowed for this chat."}
          </span>
          {allowed ? (
            <button type="button" className="panel__primary" onClick={() => ask("computer_stop")}>
              Stop now
            </button>
          ) : (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {DURATIONS.map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  className="panel__secondary"
                  onClick={() => ask("computer_allow", { minutes })}
                >
                  Allow for {String(minutes)} minutes
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

export default ComputerUsePanel;
