import { cleanLabel } from "./mermaid.js";

/**
 * A small, safe mermaid sequence-diagram subset for chat answers
 * (ledger C10), beside the flowchart parser in mermaid.ts. Participants,
 * messages and notes become rows the app draws as SVG; blocks and
 * anything else return null and the caller shows the source.
 */

/** One participant in a sequence diagram, in declaration order. */
export interface SequenceActor {
  readonly id: string;
  readonly label: string;
}

/** One message (or note) row, top to bottom. */
export interface SequenceStep {
  readonly kind: "message" | "note";
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly dashed: boolean;
}

export interface SequenceDiagram {
  readonly actors: readonly SequenceActor[];
  readonly steps: readonly SequenceStep[];
}

const MAX_ACTORS = 12;
const MAX_STEPS = 80;
/** `A->>B: label`, `A-->>B: label`, `A->B:`, `A-xB:` and friends. */
const MESSAGE_REF =
  /^([A-Za-z0-9_-]*[A-Za-z0-9_])\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*([A-Za-z0-9_-]*[A-Za-z0-9_])\s*:\s*(.*)$/;

/**
 * Parse a mermaid sequence diagram: participants (with `as` labels),
 * messages, and notes. Blocks (`alt`, `loop`, `opt`, `par`) return null
 * like every unsupported kind — the source shows instead of a drawing
 * that dropped the condition. Activation lines carry no meaning the
 * drawing needs and are skipped.
 */
export function parseSequence(source: string): SequenceDiagram | null {
  const lines = source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("%%"));
  if ((lines[0] ?? "") !== "sequenceDiagram") return null;
  const actors = new Map<string, string>();
  const steps: SequenceStep[] = [];
  const ensure = (id: string): void => {
    if (!actors.has(id)) actors.set(id, id);
  };
  for (const line of lines.slice(1)) {
    if (/^(alt|else|opt|loop|par|and|critical|break|end|rect|box)\b/.test(line)) return null;
    if (/^(activate|deactivate|autonumber)\b/.test(line) || /^[A-Za-z0-9_-]+[+-]$/.test(line)) continue;
    const participant = /^(?:participant|actor)\s+([A-Za-z0-9_-]+)(?:\s+as\s+(.+))?$/.exec(line);
    if (participant !== null) {
      const id = participant[1] ?? "";
      actors.set(id, cleanLabel(participant[2] ?? id));
      continue;
    }
    const note = /^Note\s+(?:over|left of|right of)\s+([A-Za-z0-9_-]+)(?:\s*,\s*([A-Za-z0-9_-]+))?\s*:\s*(.*)$/i.exec(line);
    if (note !== null) {
      const from = note[1] ?? "";
      const to = note[2] ?? from;
      ensure(from);
      ensure(to);
      steps.push({ kind: "note", from, to, label: cleanLabel(note[3] ?? ""), dashed: false });
      continue;
    }
    const message = MESSAGE_REF.exec(line);
    if (message === null) return null;
    const from = message[1] ?? "";
    const arrow = message[2] ?? "->>";
    const to = message[3] ?? "";
    ensure(from);
    ensure(to);
    steps.push({
      kind: "message",
      from,
      to,
      label: cleanLabel(message[4] ?? ""),
      dashed: arrow.startsWith("--"),
    });
    if (actors.size > MAX_ACTORS || steps.length > MAX_STEPS) return null;
  }
  if (actors.size === 0 || steps.length === 0) return null;
  return {
    actors: [...actors].map(([id, label]) => ({ id, label })),
    steps,
  };
}
