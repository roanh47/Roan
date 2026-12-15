import { useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import {
  chordFromEvent,
  DEFAULT_KEYBINDINGS,
  formatChord,
  KEY_ACTIONS,
  KEY_ACTION_LABEL,
  resolveKeybindings,
  type KeyAction,
  type KeybindingOverrides,
} from "../../../src/keybindings.js";

/**
 * Settings → Keyboard: rebind the global keys. The bindings are synced
 * settings, so a chord chosen here is the same on every device (Ctrl on
 * Windows/Linux, Cmd on macOS — one `mod` in storage). Rebind captures
 * the next chord pressed; the daemon refuses a chord another action
 * already holds, by name, and this page shows that refusal.
 */
export function KeybindingsPanel({ client }: { client: ChainClient }): ReactElement {
  const [overrides, setOverrides] = useState<KeybindingOverrides>({});
  const [capturing, setCapturing] = useState<KeyAction | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const resolved = resolveKeybindings(overrides);

  useEffect(() => {
    let alive = true;
    void client
      .request<{ keybindings?: KeybindingOverrides }>("keybindings")
      .then((answer) => {
        if (alive) setOverrides(answer.keybindings ?? {});
      })
      .catch(() => {
        if (alive) setStatus("could not load the keybindings");
      });
    return () => {
      alive = false;
    };
  }, [client]);

  function send(data: Record<string, unknown>, done: string): void {
    void client
      .request<{ ok?: boolean; error?: string; keybindings?: KeybindingOverrides }>(
        "keybindings",
        data,
      )
      .then((answer) => {
        if (answer.ok === true) {
          setOverrides(answer.keybindings ?? {});
          setStatus(done);
        } else {
          setStatus(answer.error ?? "that did not save");
        }
      })
      .catch(() => setStatus("that did not save"));
  }

  useEffect(() => {
    if (capturing === null) return;
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setCapturing(null);
        return;
      }
      const chord = chordFromEvent(event);
      if (chord === null) {
        setStatus("That chord cannot be a binding: hold Ctrl/Cmd with a key (Escape cancels).");
        return;
      }
      const action = capturing;
      setCapturing(null);
      send({ action, chord }, `${KEY_ACTION_LABEL[action]}: ${formatChord(chord)}`);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // send is stable enough for one capture; re-binding per render is fine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturing, client]);

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Keyboard</h2>
      </header>
      <p className="panel__sub">
        The global keys, the same on every device. Ctrl/Cmd means Ctrl on Windows and Linux, Cmd on
        macOS. Enter and Shift+Enter in the composer are not rebindable.
      </p>
      {status !== null ? <p className="panel__status" role="status">{status}</p> : null}
      <ul className="panel__list">
        {KEY_ACTIONS.map((action) => {
          const chord = resolved[action];
          const changed = overrides[action] !== undefined;
          return (
            <li key={action} className="toolrow">
              <span className="toolrow__name">{KEY_ACTION_LABEL[action]}</span>
              <span className="toolrow__source">
                {capturing === action ? "press a chord…" : formatChord(chord)}
                {changed ? ` (default ${formatChord(DEFAULT_KEYBINDINGS[action])})` : ""}
              </span>
              <button
                type="button"
                className="panel__secondary"
                aria-pressed={capturing === action}
                onClick={() => setCapturing(capturing === action ? null : action)}
              >
                Rebind
              </button>
              {chord.length > 0 ? (
                <button
                  type="button"
                  className="panel__secondary"
                  onClick={() => send({ action, chord: "" }, `${KEY_ACTION_LABEL[action]} unbound`)}
                >
                  Unbind
                </button>
              ) : null}
              {changed ? (
                <button
                  type="button"
                  className="panel__secondary"
                  onClick={() => send({ action, chord: null }, `${KEY_ACTION_LABEL[action]} reset`)}
                >
                  Reset
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        className="panel__secondary"
        onClick={() => send({ reset: true }, "all keybindings reset to the shipped keys")}
      >
        Reset all to defaults
      </button>
    </section>
  );
}

export default KeybindingsPanel;
