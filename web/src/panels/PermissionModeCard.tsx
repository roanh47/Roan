import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

export type PermissionMode = "ask" | "accept-edits" | "open";

export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
  ask: "Ask",
  "accept-edits": "Accept edits",
  open: "Open",
};

const MODES: readonly { mode: PermissionMode; label: string; hint: string }[] = [
  {
    mode: "ask",
    label: "Ask",
    hint: "Roan asks before anything that changes something — file edits, shell commands, sending, deleting. Reading never asks.",
  },
  {
    mode: "accept-edits",
    label: "Accept edits",
    hint: "File edits run without asking. Shell commands, sending, deleting and other tools still ask.",
  },
  {
    mode: "open",
    label: "Open",
    hint: "The default: tools run without asking, except the ones you marked ask-first under Tools & rules.",
  },
];

/**
 * The permission preset, synced to every device. Per-tool rules still apply
 * on top, a learned allow still silences a tool, and a dangerous shell line
 * asks in every mode — there is no mode that skips that question.
 */
export function PermissionModeCard({
  client,
  current,
}: {
  client: ChainClient;
  current: PermissionMode;
}): ReactElement {
  const [mode, setMode] = useState<PermissionMode>(current);
  const [note, setNote] = useState<string | null>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => setMode(current), [current]);

  async function pick(next: PermissionMode): Promise<void> {
    setMode(next);
    setNote(null);
    try {
      const answer = await client.request<{ ok?: boolean; mode?: PermissionMode; error?: string }>(
        "permission_mode",
        { mode: next },
      );
      if (answer.ok === true && answer.mode !== undefined) setMode(answer.mode);
      else setNote(answer.error ?? "that did not save");
    } catch (error: unknown) {
      setNote(error instanceof Error ? error.message : "that did not save");
    }
  }

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Permissions</h2>
      </header>
      <p className="panel__sub">
        How much Roan may do before asking. The choice syncs to every device. A dangerous shell
        command asks in every mode, and a tool you marked ask-first keeps asking.
      </p>
      <div
        role="radiogroup"
        aria-label="Permission mode"
        onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
          const delta =
            event.key === "ArrowDown" || event.key === "ArrowRight"
              ? 1
              : event.key === "ArrowUp" || event.key === "ArrowLeft"
                ? -1
                : 0;
          if (delta === 0 && event.key !== "Home" && event.key !== "End") return;
          event.preventDefault();
          const at = MODES.findIndex((entry) => entry.mode === mode);
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? MODES.length - 1
                : (at + delta + MODES.length) % MODES.length;
          const entry = MODES[next];
          if (entry !== undefined) void pick(entry.mode);
          buttons.current[next]?.focus();
        }}
      >
        {MODES.map((entry, index) => (
          <button
            key={entry.mode}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={mode === entry.mode}
            tabIndex={mode === entry.mode ? 0 : -1}
            className={mode === entry.mode ? "settings__row settings__row--active" : "settings__row"}
            onClick={() => void pick(entry.mode)}
          >
            <span className="settings__cell">
              <span className="settings__label">
                {entry.label}
                {mode === entry.mode ? " ✓" : ""}
              </span>
              <span className="settings__hint">{entry.hint}</span>
            </span>
          </button>
        ))}
      </div>
      {note !== null ? <p className="panel__status" role="status">{note}</p> : null}
    </section>
  );
}
