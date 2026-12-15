import type { ReactElement } from "react";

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
  return (
    <div
      role="group"
      aria-label="Thinking effort"
      style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "calc(13px * var(--font-scale))" }}
    >
      {labelled ? <span style={{ color: "var(--faint)" }}>Thinking effort</span> : null}
      {EFFORTS.map((level) => (
        <button
          key={level}
          type="button"
          aria-pressed={effort === level}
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
