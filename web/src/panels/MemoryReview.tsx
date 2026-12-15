import { useCallback, useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

/**
 * The memory review queue: facts Roan distilled from finished chats,
 * synced to every device but not remembered until the owner approves
 * one. Approve as-is, edit then approve, or reject — a rejected wording
 * is not proposed again.
 */
interface Candidate {
  id: string;
  text: string;
  source?: string;
  node?: string;
  seq: number;
  ts?: number;
  status: "pending" | "approved" | "rejected";
  finalText?: string;
}

interface QueueAnswer {
  ok?: boolean;
  error?: string;
  synced?: boolean;
  pending?: Candidate[];
  decided?: Candidate[];
}

function provenance(candidate: Candidate): string {
  const parts = ["synced, not remembered yet"];
  if (candidate.source !== undefined) parts.push(`from chat ${candidate.source.slice(0, 8)}`);
  if (candidate.ts !== undefined) parts.push(new Date(candidate.ts).toLocaleDateString());
  return parts.join(" · ");
}

export function MemoryReview({ client }: { client: ChainClient }): ReactElement {
  const [pending, setPending] = useState<Candidate[] | null>(null);
  const [decided, setDecided] = useState<Candidate[]>([]);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const take = useCallback((answer: QueueAnswer): void => {
    if (answer.ok === true) {
      setPending(answer.pending ?? []);
      setDecided(answer.decided ?? []);
      setStatus(null);
    } else setStatus(answer.error ?? "that did not work");
  }, []);

  useEffect(() => {
    void client
      .request<QueueAnswer>("memory_review")
      .then(take)
      .catch(() => setStatus("could not read the review queue"));
  }, [client, take]);

  function decide(candidate: Candidate, decision: "approved" | "rejected"): void {
    const text = editing?.id === candidate.id ? editing.text.trim() : undefined;
    void client
      .request<QueueAnswer>("memory_decide", {
        id: candidate.id,
        decision,
        ...(decision === "approved" && text !== undefined && text !== candidate.text ? { text } : {}),
      })
      .then((answer) => {
        take(answer);
        if (answer.ok === true) setEditing(null);
      })
      .catch(() => setStatus("that did not work"));
  }

  if (pending !== null && pending.length === 0 && decided.length === 0 && status === null) {
    return (
      <div className="panel__form">
        <span className="panel__path">Waiting for your review</span>
        <span className="panel__sub">Nothing waiting. Facts Roan distils from a chat land here first.</span>
      </div>
    );
  }

  return (
    <div className="panel__form">
      <span className="panel__path">Waiting for your review</span>
      <span className="panel__sub">
        Facts Roan distilled from finished chats. Nothing here is remembered until you approve it.
      </span>
      {status !== null ? (
        <p className="panel__status" role="status">
          {status}
        </p>
      ) : null}
      <ul className="panel__list">
        {(pending ?? []).map((candidate) => (
          <li key={candidate.id} className="panel__item">
            {editing?.id === candidate.id ? (
              <textarea
                className="panel__input panel__textarea"
                aria-label="Edited memory"
                value={editing.text}
                onChange={(event) => setEditing({ id: candidate.id, text: event.target.value })}
              />
            ) : (
              <span className="panel__sub" style={{ whiteSpace: "pre-wrap" }}>
                {candidate.text}
              </span>
            )}
            <span className="panel__sub">{provenance(candidate)}</span>
            <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className="panel__primary"
                aria-label={`Approve memory: ${candidate.text.slice(0, 60)}`}
                disabled={editing?.id === candidate.id && editing.text.trim().length === 0}
                onClick={() => decide(candidate, "approved")}
              >
                {editing?.id === candidate.id ? "Approve edited" : "Approve"}
              </button>
              {editing?.id === candidate.id ? (
                <button type="button" className="panel__secondary" onClick={() => setEditing(null)}>
                  Cancel edit
                </button>
              ) : (
                <button
                  type="button"
                  className="panel__secondary"
                  aria-label={`Edit memory before approving: ${candidate.text.slice(0, 60)}`}
                  onClick={() => setEditing({ id: candidate.id, text: candidate.text })}
                >
                  Edit
                </button>
              )}
              <button
                type="button"
                className="panel__secondary"
                aria-label={`Reject memory: ${candidate.text.slice(0, 60)}`}
                onClick={() => decide(candidate, "rejected")}
              >
                Reject
              </button>
            </span>
          </li>
        ))}
        {pending === null ? <li className="panel__empty">Loading…</li> : null}
      </ul>
      {decided.length > 0 ? (
        <span className="panel__sub">
          Recently decided:{" "}
          {decided
            .map((candidate) => `${candidate.status} “${(candidate.finalText ?? candidate.text).slice(0, 60)}”`)
            .join("; ")}
        </span>
      ) : null}
    </div>
  );
}

export default MemoryReview;
