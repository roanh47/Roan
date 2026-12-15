import { useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";

/**
 * How hard the model thinks: low, normal or high. One picker for the
 * model sheet and the Model roles page, which each drew their own copy
 * of the same three pills before.
 */

export const EFFORTS = ["low", "normal", "high"] as const;
export type Effort = (typeof EFFORTS)[number];

export function isEffort(value: unknown): value is Effort {
  return value === "low" || value === "normal" || value === "high";
}

export const EFFORT_LABEL: Record<Effort, string> = { low: "Low", normal: "Normal", high: "High" };

export function EffortPicker({
  effort,
  onPick,
  labelled = false,
}: {
  effort: Effort | null;
  onPick: (level: Effort) => void;
  /** Show the "Thinking effort" caption beside the pills (the sheet). */
  labelled?: boolean;
}): ReactElement {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = effort === null ? 0 : EFFORTS.indexOf(effort);
  // One choice of three is a radiogroup, not three toggles: one Tab
  // stop, arrows move and pick (the radio pattern screen readers expect).
  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    const delta =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (delta === 0 && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? EFFORTS.length - 1
          : (selected + delta + EFFORTS.length) % EFFORTS.length;
    const level = EFFORTS[next];
    if (level !== undefined) onPick(level);
    buttons.current[next]?.focus();
  }
  return (
    <div
      role="radiogroup"
      aria-label="Thinking effort"
      onKeyDown={onKeyDown}
      style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "calc(13px * var(--font-scale))" }}
    >
      {labelled ? <span style={{ color: "var(--faint)" }}>Thinking effort</span> : null}
      {EFFORTS.map((level, index) => (
        <button
          key={level}
          ref={(node) => {
            buttons.current[index] = node;
          }}
          type="button"
          role="radio"
          aria-checked={effort === level}
          tabIndex={index === selected ? 0 : -1}
          onClick={() => onPick(level)}
          style={{
            padding: "8px 14px",
            minHeight: 36,
            border: "1px solid var(--line-soft)",
            borderRadius: 999,
            background:
              effort === level ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "transparent",
            color: effort === level ? "var(--accent)" : "inherit",
            cursor: "pointer",
          }}
        >
          {EFFORT_LABEL[level]}
        </button>
      ))}
    </div>
  );
}
