import type { ReactElement } from "react";

/**
 * How full the conversation's context is, and the way out when it fills.
 *
 * The meter shows the prompt size against the model's catalog window —
 * measured from the last turn's reported usage when there is one, a
 * character-ratio estimate (marked `~`) before that. An uncatalogued
 * model has no window to divide by, so it shows the count alone rather
 * than inventing a percentage. The Compact button beside it is the
 * screen for /compact: preview first, apply only on confirmation.
 */

export interface MeterReading {
  readonly usedTokens: number;
  readonly windowTokens: number | null;
  readonly percent: number | null;
  readonly estimated: boolean;
}

export interface CompactPreviewData {
  readonly previewId: string;
  readonly summary: string;
  readonly summarised: number;
  readonly kept: number;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
}

/** 1234567 → "1.2M", 12345 → "12k", 950 → "950". */
export function shortTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${String(Math.round(value / 1000))}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function meterLabel(meter: MeterReading): string {
  const used = `${meter.estimated ? "~" : ""}${shortTokens(meter.usedTokens)}`;
  if (meter.windowTokens === null || meter.percent === null || !Number.isFinite(meter.percent)) {
    return `${used} tokens`;
  }
  return `${used} / ${shortTokens(meter.windowTokens)} · ${String(Math.max(0, Math.round(meter.percent)))}%`;
}

export function ContextMeter({
  meter,
  onCompact,
  compactDisabled,
  onRecap,
}: {
  meter: MeterReading | null;
  onCompact: () => void;
  compactDisabled: boolean;
  onRecap?: () => void;
}): ReactElement | null {
  if (meter === null) return null;
  const percent =
    meter.percent !== null && Number.isFinite(meter.percent)
      ? Math.min(100, Math.max(0, meter.percent))
      : 0;
  const tone = percent >= 90 ? "var(--danger, #c0392b)" : percent >= 70 ? "var(--warn, #b7791f)" : "var(--accent)";
  return (
    <div
      className="contextmeter"
      style={{ display: "flex", alignItems: "center", gap: 10, padding: "4px 2px" }}
    >
      <div
        role="meter"
        aria-label="Context used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        style={{
          flex: "1 1 auto",
          height: 6,
          borderRadius: 3,
          background: "var(--surface-2)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${String(percent)}%`,
            height: "100%",
            background: tone,
          }}
        />
      </div>
      <span className="panel__sub" style={{ whiteSpace: "nowrap" }}>
        context {meterLabel(meter)}
      </span>
      {onRecap !== undefined ? (
        <button
          type="button"
          className="rail__button"
          onClick={onRecap}
          title="What happened in this chat so far"
        >
          Recap
        </button>
      ) : null}
      <button
        type="button"
        className="rail__button"
        onClick={onCompact}
        disabled={compactDisabled}
        title="Summarise the older part of this conversation"
      >
        Compact
      </button>
    </div>
  );
}

/**
 * The compaction preview: what will be summarised, the summary itself,
 * and the estimated tokens before and after. Nothing has changed yet —
 * Apply stores the summary, Cancel leaves the conversation as it is.
 */
export function CompactCard({
  preview,
  busy,
  onApply,
  onCancel,
}: {
  preview: CompactPreviewData;
  busy: boolean;
  onApply: () => void;
  onCancel: () => void;
}): ReactElement {
  return (
    <section className="panel" aria-label="Compaction preview" style={{ margin: "8px 0" }}>
      <header className="panel__head">
        <h2 className="panel__title">Compact this conversation?</h2>
      </header>
      <p className="panel__sub">
        {String(preview.summarised)} messages become the summary below; the last{" "}
        {String(preview.kept)} stay whole. Estimated context ~{shortTokens(preview.tokensBefore)}{" "}
        → ~{shortTokens(preview.tokensAfter)} tokens. The messages themselves stay in the
        conversation — only what Roan sends the model changes.
      </p>
      <pre
        className="panel__sub"
        style={{ whiteSpace: "pre-wrap", maxHeight: 220, overflowY: "auto", fontFamily: "inherit" }}
      >
        {preview.summary}
      </pre>
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="panel__primary" onClick={onApply} disabled={busy}>
          Apply compaction
        </button>
        <button type="button" className="panel__secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </section>
  );
}
