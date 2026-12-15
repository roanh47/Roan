/**
 * Folding memory events: applied facts and the review queue, one rule set.
 *
 * Distilled facts no longer apply themselves. A finished session appends a
 * `memory_candidate`; it is synced like everything else in the chain, but no
 * fold hands it to MEMORY.md, the prompt or recall until a person approves
 * it with a `memory_decision`. Approving may carry edited text, and the
 * edited text is the fact that lands. Rejecting is final for that candidate
 * and also stops the distiller proposing the same wording again.
 *
 * Plain `{ text }` memory events predate the queue (and are still what the
 * owner typing a fact, or the memory tool at the owner's word, appends):
 * those are applied facts, exactly as before. Nothing already remembered is
 * retroactively un-applied by the queue existing.
 */

import type { Event } from "../protocol/types.js";

/** `data.kind` of a distilled fact waiting for a person. */
export const MEMORY_CANDIDATE_KIND = "memory_candidate" as const;

/** `data.kind` of a person's approve/reject answer to a candidate. */
export const MEMORY_DECISION_KIND = "memory_decision" as const;

/** Longest fact a candidate or an edit may carry; facts are one sentence. */
export const MAX_FACT_CHARS = 1000;

export type MemoryCandidateStatus = "pending" | "approved" | "rejected";

/** One distilled fact and where it came from, as folded from the chain. */
export interface MemoryCandidate {
  readonly id: string;
  readonly text: string;
  /** Session the fact was distilled from, when the event named one. */
  readonly source?: string;
  /** Node that proposed it; provenance, never an address. */
  readonly node?: string;
  readonly seq: number;
  readonly ts?: number;
  readonly status: MemoryCandidateStatus;
  /** The text that landed, when approval edited it. */
  readonly finalText?: string;
  readonly decidedSeq?: number;
}

/** The minimum a fold needs; the chain's `Event` satisfies it. */
export interface MemoryEventLike {
  readonly type: string;
  readonly data: unknown;
  readonly seq?: number;
  readonly node?: string;
  readonly ts?: number;
}

/**
 * The comparison key for a fact: lower-cased, whitespace collapsed to single
 * spaces, trimmed. Two facts with the same key are the same fact.
 */
export function normaliseFact(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function cleanText(value: unknown, max = MAX_FACT_CHARS): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length === 0 || clean.length > max ? null : clean;
}

function cleanId(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** The candidate payload to append for a distilled fact. Always pending. */
export function memoryCandidatePayload(fact: { text: string; source: string }, id: string): Record<string, unknown> {
  return { kind: MEMORY_CANDIDATE_KIND, id, text: fact.text, source: fact.source, status: "pending" };
}

/** The decision payload to append; `text` is the owner's edit, when given. */
export function memoryDecisionPayload(
  id: string,
  decision: "approved" | "rejected",
  text?: string,
): Record<string, unknown> {
  return {
    kind: MEMORY_DECISION_KIND,
    id,
    decision,
    ...(decision === "approved" && text !== undefined ? { text } : {}),
  };
}

/**
 * Every candidate in the chain, oldest first. A second candidate reusing an
 * id does not rewrite the first, and the first decision wins: an approval
 * cannot be taken back by a later rejection event (forgetting the applied
 * fact is the way back), and a rejection cannot be quietly approved later.
 * Status is never read from the candidate payload, so the distiller cannot
 * approve itself by claiming it was approved.
 */
export function foldMemoryCandidates(events: readonly MemoryEventLike[]): MemoryCandidate[] {
  const byId = new Map<string, MemoryCandidate>();
  for (const event of [...events].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))) {
    if (event.type !== "memory") continue;
    const data = asRecord(event.data);
    if (data === null) continue;
    if (data["kind"] === MEMORY_CANDIDATE_KIND) {
      const id = cleanId(data["id"]);
      const text = cleanText(data["text"]);
      if (id === null || text === null || byId.has(id)) continue;
      const source = cleanId(data["source"]);
      byId.set(id, {
        id,
        text,
        ...(source === null ? {} : { source }),
        ...(event.node === undefined ? {} : { node: event.node }),
        seq: event.seq ?? 0,
        ...(event.ts === undefined ? {} : { ts: event.ts }),
        status: "pending",
      });
      continue;
    }
    if (data["kind"] !== MEMORY_DECISION_KIND) continue;
    const id = cleanId(data["id"]);
    const candidate = id === null ? undefined : byId.get(id);
    if (candidate === undefined || candidate.status !== "pending") continue;
    if (data["decision"] === "rejected") {
      byId.set(candidate.id, { ...candidate, status: "rejected", decidedSeq: event.seq ?? 0 });
    } else if (data["decision"] === "approved") {
      const edited = cleanText(data["text"]);
      byId.set(candidate.id, {
        ...candidate,
        status: "approved",
        decidedSeq: event.seq ?? 0,
        ...(edited === null || edited === candidate.text ? {} : { finalText: edited }),
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/** The candidates still waiting for a person, oldest first. */
export function pendingMemoryCandidates(events: readonly MemoryEventLike[]): MemoryCandidate[] {
  return foldMemoryCandidates(events).filter((candidate) => candidate.status === "pending");
}

/**
 * The applied facts, newest text per normalised fact, oldest fact first.
 * Pending and rejected candidates contribute nothing; an approved candidate
 * contributes its final text at the approval's seq. A `forgotten` event
 * removes its fact, whichever door the fact came in through.
 */
export function foldFacts(events: readonly Event[]): { text: string; seq: number }[] {
  const candidates = new Map(foldMemoryCandidates(events).map((candidate) => [candidate.id, candidate]));
  const kept = new Map<string, { text: string; seq: number }>();
  const apply = (text: string, seq: number): void => {
    const key = normaliseFact(text);
    if (key.length > 0) kept.set(key, { text, seq });
  };

  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (event.type !== "memory") continue;
    const data = asRecord(event.data);
    if (data === null) continue;
    if (data["kind"] === MEMORY_CANDIDATE_KIND) continue;
    if (data["kind"] === MEMORY_DECISION_KIND) {
      const id = cleanId(data["id"]);
      const candidate = id === null ? undefined : candidates.get(id);
      // Only the decision the fold accepted counts, at its own seq.
      if (candidate?.status === "approved" && candidate.decidedSeq === event.seq) {
        apply(candidate.finalText ?? candidate.text, event.seq);
      }
      continue;
    }
    const text = cleanText(data["text"], Number.MAX_SAFE_INTEGER);
    if (text === null) continue;
    if (data["forgotten"] === true) {
      kept.delete(normaliseFact(text));
      continue;
    }
    apply(text, event.seq);
  }
  return [...kept.values()].sort((a, b) => a.seq - b.seq);
}

/** The applied facts as plain text, oldest first. */
export function memoryTexts(events: readonly Event[]): string[] {
  return foldFacts(events).map((fact) => fact.text);
}

/**
 * Every wording the distiller must not propose again: applied facts, facts
 * already waiting in the queue, and facts the owner already refused.
 */
export function memoryKnownTexts(events: readonly Event[]): string[] {
  const known = new Map<string, string>();
  for (const text of memoryTexts(events)) known.set(normaliseFact(text), text);
  for (const candidate of foldMemoryCandidates(events)) {
    known.set(normaliseFact(candidate.text), candidate.text);
    if (candidate.finalText !== undefined) known.set(normaliseFact(candidate.finalText), candidate.finalText);
  }
  return [...known.values()];
}
