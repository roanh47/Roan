import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";

import type { ChainClient } from "../chain.js";

/** One tool decision as the daemon recorded it on this device. */
export interface AuditEntryView {
  seq: number;
  at: number;
  tool: string;
  decision: "allow" | "ask" | "deny";
  paths: readonly string[];
  reason: string;
}

export type AuditDecisionFilter = "all" | "allow" | "ask" | "deny";

/** Filters entries the way the screen's controls say. Newest first stays. */
export function filterAuditEntries(
  entries: readonly AuditEntryView[],
  decision: AuditDecisionFilter,
  query: string,
): AuditEntryView[] {
  const needle = query.trim().toLowerCase();
  return entries
    .filter((entry) => decision === "all" || entry.decision === decision)
    .filter(
      (entry) =>
        needle.length === 0 ||
        entry.tool.toLowerCase().includes(needle) ||
        entry.reason.toLowerCase().includes(needle) ||
        entry.paths.some((path) => path.toLowerCase().includes(needle)),
    );
}

function when(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return "";
  return new Date(at).toLocaleString();
}

/**
 * Audit: every tool decision this device made — allowed, asked, refused —
 * and every pairing attempt (invites minted, redeemed, refused, devices
 * revoked), newest first, filterable by verdict or a word. The log is local to this
 * machine (a log, never synced), so this page answers for this device only.
 */
export function AuditPanel({ client }: { client: ChainClient }): ReactElement {
  const [entries, setEntries] = useState<AuditEntryView[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [decision, setDecision] = useState<AuditDecisionFilter>("all");
  const [query, setQuery] = useState("");

  const load = useCallback((): void => {
    void client
      .request<{ ok?: boolean; entries?: AuditEntryView[]; error?: string }>("audit_list", { limit: 500 })
      .then((answer) => {
        setEntries(answer.entries ?? []);
        setNote(answer.error ?? null);
      })
      .catch((error: unknown) =>
        setNote(error instanceof Error ? error.message : "the daemon did not answer"),
      );
  }, [client]);

  useEffect(load, [load]);

  const shown = useMemo(
    () => filterAuditEntries(entries ?? [], decision, query),
    [entries, decision, query],
  );

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Audit</h2>
      </header>
      <p className="panel__sub">
        Tool decisions and pairing attempts on this device, newest first. This log stays on this
        machine; other devices keep their own.
      </p>
      {note !== null ? <p className="panel__status" role="status">{note}</p> : null}
      <input
        className="panel__input"
        aria-label="Filter the audit log"
        placeholder="Filter by tool, path or reason"
        value={query}
        spellCheck={false}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {(["all", "allow", "ask", "deny"] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={decision === value ? "panel__primary" : "panel__secondary"}
            aria-pressed={decision === value}
            onClick={() => setDecision(value)}
          >
            {value === "all" ? "All" : value === "allow" ? "Allowed" : value === "ask" ? "Asked" : "Refused"}
          </button>
        ))}
        <button type="button" className="panel__secondary" onClick={load}>
          Refresh
        </button>
      </div>
      {entries === null && note === null ? <p className="panel__sub">Loading…</p> : null}
      {entries !== null && shown.length === 0 ? (
        <p className="panel__empty">No decisions match. Tool calls Roan makes here will land in this list.</p>
      ) : null}
      <ul className="panel__list">
        {shown.map((entry) => (
          <li key={entry.seq} className="toolrow">
            <span className="toolrow__name">
              #{String(entry.seq)} {entry.tool} · {entry.decision}
            </span>
            <span className="toolrow__source">
              {when(entry.at)}
              {entry.paths.length > 0 ? ` · ${entry.paths.join(", ")}` : ""}
              {entry.reason.length > 0 ? ` · ${entry.reason}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default AuditPanel;
