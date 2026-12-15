import type { ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { minutesLeft, useComputerState } from "../useComputerState.js";

/**
 * A31: the in-chat "Roan is controlling this device" bar.
 *
 * A computer-use grant used to be visible only on its settings page, so
 * the chat where Roan was moving this device's mouse said nothing about
 * it. The bar sits in the dock above the composer for exactly as long as
 * this conversation holds a live grant on this device, names the minutes
 * left, and carries the Stop that takes the grant back at once (rule 8:
 * the switch is on a screen, in the chat it belongs to).
 *
 * It reads this device's daemon, so it only ever claims "this device"
 * where that is true: on a phone looking at the same chat the driver is
 * unavailable and no bar appears, even though the grant itself is synced.
 */
export function ControllingBar({
  client,
  session,
}: {
  client: ChainClient;
  session: string | null;
}): ReactElement | null {
  const { state, now, ask } = useComputerState(client, session);
  if (state?.ok !== true || state.available !== true || state.allowed !== true) return null;
  const left = minutesLeft(state.expiresAt, now);
  return (
    <div className="controllingbar" role="group" aria-label="Roan is controlling this device">
      <span className="dock__dot" aria-hidden="true" />
      <span className="controllingbar__text" role="status">
        Roan is controlling this device
        {left > 0 ? ` · ${String(left)} ${left === 1 ? "minute" : "minutes"} left` : ""}
      </span>
      <button type="button" className="dock__stop" onClick={() => ask("computer_stop")}>
        Stop
      </button>
    </div>
  );
}

export default ControllingBar;
