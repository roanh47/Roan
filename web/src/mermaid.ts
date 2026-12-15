/**
 * A small, safe mermaid flowchart subset for chat answers (ledger C10),
 * without a dependency. `flowchart`/`graph` diagrams with the node shapes
 * and arrows models actually emit become a laid-out node/edge list the app
 * draws as SVG; sequence diagrams parse below the flowchart. Anything
 * else — subgraphs, styling directives, sequence blocks — returns null
 * and the caller shows the source as a code
 * block with a note, never a half-drawn diagram pretending to be whole.
 */

export type FlowDirection = "down" | "right";

export interface FlowNode {
  readonly id: string;
  readonly label: string;
  readonly shape: "box" | "round" | "diamond" | "circle";
  /** Layer from the sources (0-based) and slot inside the layer. */
  readonly layer: number;
  readonly slot: number;
}

export interface FlowEdge {
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly dashed: boolean;
  readonly arrow: boolean;
}

export interface Flowchart {
  readonly direction: FlowDirection;
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
  readonly layers: number;
  readonly widest: number;
}

const MAX_NODES = 60;
const MAX_EDGES = 120;

/** `A`, `A[Label]`, `A(Label)`, `A{Label}`, `A((Label))`, `A["Label"]`. */
const NODE_REF =
  /^([A-Za-z0-9_-]+)(\(\(([^)]*)\)\)|\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\})?/;
/** `-->`, `---`, `-.->`, `==>`, with an optional `|label|` after. */
const EDGE_REF = /^(-->|---|-\.->|==>|--x|--o)(?:\|([^|]*)\|)?/;

interface RawNode {
  label: string;
  shape: FlowNode["shape"];
}

function cleanLabel(raw: string): string {
  return raw.trim().replace(/^"(.*)"$/, "$1").replace(/<br\s*\/?>/gi, " ").trim();
}

function parseNodeRef(
  text: string,
  nodes: Map<string, RawNode>,
): { id: string; rest: string } | null {
  const match = NODE_REF.exec(text);
  if (match === null) return null;
  const id = match[1] ?? "";
  const label =
    match[3] ?? match[4] ?? match[5] ?? match[6] ?? undefined;
  const shape: FlowNode["shape"] =
    match[3] !== undefined
      ? "circle"
      : match[6] !== undefined
        ? "diamond"
        : match[5] !== undefined
          ? "round"
          : "box";
  const existing = nodes.get(id);
  if (label !== undefined && cleanLabel(label).length > 0) {
    nodes.set(id, { label: cleanLabel(label), shape });
  } else if (existing === undefined) {
    nodes.set(id, { label: id, shape });
  }
  return { id, rest: text.slice(match[0].length).trim() };
}

/**
 * Parse a mermaid source. Null means "not the supported subset" — the
 * caller falls back to showing the source, so nothing is silently lost.
 */
export function parseFlowchart(source: string): Flowchart | null {
  const lines = source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("%%"));
  const header = lines[0] ?? "";
  const headerMatch = /^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)$/.exec(header);
  if (headerMatch === null) return null;
  const direction: FlowDirection =
    headerMatch[1] === "LR" || headerMatch[1] === "RL" ? "right" : "down";
  const reversed = headerMatch[1] === "BT" || headerMatch[1] === "RL";

  const nodes = new Map<string, RawNode>();
  const edges: FlowEdge[] = [];
  for (const line of lines.slice(1)) {
    // Directives and grouping are outside the subset; refuse the whole
    // diagram rather than dropping the part that carried meaning.
    if (/^(subgraph|end|classDef|class|style|click|linkStyle|direction)\b/.test(line)) {
      return null;
    }
    let rest = line.replace(/;$/, "").trim();
    const first = parseNodeRef(rest, nodes);
    if (first === null) return null;
    let from = first.id;
    rest = first.rest;
    while (rest.length > 0) {
      const edge = EDGE_REF.exec(rest);
      if (edge === null) return null;
      const arrowKind = edge[1] ?? "-->";
      const label = cleanLabel(edge[2] ?? "");
      rest = rest.slice(edge[0].length).trim();
      // `A -- label --> B` spelling.
      const next = parseNodeRef(rest, nodes);
      if (next === null) return null;
      edges.push({
        from: reversed ? next.id : from,
        to: reversed ? from : next.id,
        label,
        dashed: arrowKind === "-.->",
        arrow: arrowKind !== "---",
      });
      from = next.id;
      rest = next.rest;
      if (edges.length > MAX_EDGES || nodes.size > MAX_NODES) return null;
    }
  }
  if (nodes.size === 0) return null;

  // Layer by longest path from a source; cycles stop at the visited edge,
  // so a feedback loop still draws instead of hanging the layout.
  const layerOf = new Map<string, number>();
  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    const list = incoming.get(edge.to) ?? [];
    list.push(edge.from);
    incoming.set(edge.to, list);
  }
  const layer = (id: string, seen: ReadonlySet<string>): number => {
    const known = layerOf.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return 0;
    const parents = incoming.get(id) ?? [];
    const value =
      parents.length === 0
        ? 0
        : Math.max(...parents.map((parent) => layer(parent, new Set([...seen, id])) + 1));
    layerOf.set(id, value);
    return value;
  };
  const slots = new Map<number, number>();
  const laidOut: FlowNode[] = [];
  for (const [id, raw] of nodes) {
    const nodeLayer = layer(id, new Set());
    const slot = slots.get(nodeLayer) ?? 0;
    slots.set(nodeLayer, slot + 1);
    laidOut.push({ id, label: raw.label, shape: raw.shape, layer: nodeLayer, slot });
  }
  const layers = Math.max(...laidOut.map((node) => node.layer)) + 1;
  const widest = Math.max(...slots.values());
  return { direction, nodes: laidOut, edges, layers, widest };
}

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
