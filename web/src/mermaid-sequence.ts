import { cleanLabel, diagramLines, splitStatements } from "./mermaid-shared.js";

/**
 * A small, safe mermaid sequence-diagram subset for chat answers
 * (ledger C10), beside the flowchart parser in mermaid.ts. Participants,
 * messages, notes and alt/opt/loop/par blocks become rows the app draws
 * as SVG; anything else returns null and the caller shows the source.
 */

/** One participant in a sequence diagram, in declaration order. */
export interface SequenceActor {
  readonly id: string;
  readonly label: string;
}

/** One message, note or block-divider row, top to bottom. */
export interface SequenceStep {
  readonly kind: "message" | "note" | "block";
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
/**
 * `A->>B: label`, `A-->>B:`, `A->B:`, `A-xB:`, `A<<->>B:`, with an
 * optional activation `+`/`-` before the target (`A->>+B:`).
 */
const MESSAGE_REF =
  /^([A-Za-z0-9_-]*[A-Za-z0-9_])\s*(<<-->>|<<->>|-->>|->>|-->|->|--x|-x|--\)|-\))\s*[+-]?\s*([A-Za-z0-9_-]*[A-Za-z0-9_])\s*:\s*(.*)$/;
const BLOCK_OPEN = /^(alt|opt|loop|par|critical|break)\b\s*(.*)$/;
const BLOCK_MID = /^(else|and)\b\s*(.*)$/;

/**
 * Parse a mermaid sequence diagram: participants (with `as` labels,
 * `create`/`destroy`), messages, notes, and alt/opt/loop/par/critical/
 * break blocks drawn as labelled dividers. Blocks must balance — an
 * `end` without an opener, or a block left open, refuses whole rather
 * than drawing a condition that never closes. Activation and
 * autonumber lines carry no meaning the drawing needs and are skipped;
 * `rect`/`box` grouping refuses like every unsupported kind.
 */
export function parseSequence(source: string): SequenceDiagram | null {
  const lines = diagramLines(source);
  if (lines === null) return null;
  if (!/^sequenceDiagram\s*;?$/.test(lines[0] ?? "")) return null;
  const actors = new Map<string, string>();
  const steps: SequenceStep[] = [];
  const openBlocks: string[] = [];
  const ensure = (id: string): void => {
    if (!actors.has(id)) actors.set(id, id);
  };
  for (const line of lines.slice(1)) {
    for (const statement of splitStatements(line)) {
      if (/^(rect|box)\b/.test(statement)) return null;
      if (/^(activate|deactivate|autonumber)\b/.test(statement)) continue;
      const open = BLOCK_OPEN.exec(statement);
      if (open !== null) {
        const kind = open[1] ?? "alt";
        openBlocks.push(kind);
        const label = cleanLabel(open[2] ?? "");
        steps.push({
          kind: "block", from: "", to: "", dashed: false,
          label: label.length > 0 ? `${kind}: ${label}` : kind,
        });
        continue;
      }
      const mid = BLOCK_MID.exec(statement);
      if (mid !== null) {
        if (openBlocks.length === 0) return null;
        const kind = mid[1] ?? "else";
        const label = cleanLabel(mid[2] ?? "");
        steps.push({
          kind: "block", from: "", to: "", dashed: false,
          label: label.length > 0 ? `${kind}: ${label}` : kind,
        });
        continue;
      }
      if (/^end$/.test(statement)) {
        if (openBlocks.pop() === undefined) return null;
        steps.push({ kind: "block", from: "", to: "", label: "end", dashed: false });
        continue;
      }
      const participant =
        /^(?:create\s+)?(?:participant|actor)\s+([A-Za-z0-9_-]+)(?:\s+as\s+(.+))?$/.exec(statement);
      if (participant !== null) {
        const id = participant[1] ?? "";
        actors.set(id, cleanLabel(participant[2] ?? id));
        continue;
      }
      const destroy = /^destroy\s+([A-Za-z0-9_-]+)$/.exec(statement);
      if (destroy !== null) {
        ensure(destroy[1] ?? "");
        continue;
      }
      const note =
        /^Note\s+(?:over|left of|right of)\s+([A-Za-z0-9_-]+)(?:\s*,\s*([A-Za-z0-9_-]+))?\s*:\s*(.*)$/i.exec(
          statement,
        );
      if (note !== null) {
        const from = note[1] ?? "";
        const to = note[2] ?? from;
        ensure(from);
        ensure(to);
        steps.push({ kind: "note", from, to, label: cleanLabel(note[3] ?? ""), dashed: false });
        continue;
      }
      const message = MESSAGE_REF.exec(statement);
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
        dashed: arrow.startsWith("--") || arrow.startsWith("<<--"),
      });
    }
    if (actors.size > MAX_ACTORS || steps.length > MAX_STEPS) return null;
  }
  if (openBlocks.length > 0) return null;
  if (actors.size === 0 || steps.length === 0) return null;
  return {
    actors: [...actors].map(([id, label]) => ({ id, label })),
    steps,
  };
}
