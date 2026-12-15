/**
 * Shared pieces of the safe mermaid subsets (ledger C10): the laid-out
 * node/edge shape every diagram kind parses onto, label cleaning, source
 * preparation and layout. The parsers live in mermaid.ts (flowchart),
 * mermaid-sequence.ts and mermaid-state-class.ts. Anything outside a
 * subset returns null and the caller shows the source, never a
 * half-drawn diagram pretending to be whole; cosmetic styling is the
 * one exception, ignored because it carries no structure.
 *
 * Every label is plain text by the time it leaves here: markup stripped,
 * entities decoded once, length capped. The renderer draws labels as
 * React text nodes, so a hostile label can only ever be words.
 */

export type FlowDirection = "down" | "right";

export type FlowShape =
  | "box"
  | "round"
  | "diamond"
  | "circle"
  | "stadium"
  | "subroutine"
  | "cylinder"
  | "hexagon"
  | "parallelogram"
  | "trapezoid"
  | "asymmetric";

export interface FlowNode {
  readonly id: string;
  readonly label: string;
  readonly shape: FlowShape;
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
  /** A bidirectional arrow (`<-->`) draws a head at both ends. */
  readonly both?: boolean;
  /**
   * Layer as if the edge ran the other way (class inheritance: the
   * arrow points at the parent, but the parent still layers first).
   */
  readonly reverseLayout?: boolean;
}

export interface Flowchart {
  readonly direction: FlowDirection;
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
  readonly layers: number;
  readonly widest: number;
}

export interface RawFlowNode {
  label: string;
  shape: FlowShape;
}

export const MAX_FLOW_NODES = 60;
export const MAX_FLOW_EDGES = 120;
const MAX_SOURCE_CHARS = 100_000;
const MAX_LABEL_CHARS = 200;

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
};

/** A label as plain words: markup out, entities decoded once, capped. */
export function cleanLabel(raw: string): string {
  const text = raw
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z]+);/g, (whole, body: string) => {
      if (body.startsWith("#x")) {
        const code = Number.parseInt(body.slice(2), 16);
        return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      if (body.startsWith("#")) {
        const code = Number.parseInt(body.slice(1), 10);
        return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES[body.toLowerCase()] ?? whole;
    })
    // Mermaid's own entity spelling: #35; is a literal #.
    .replace(/#(\d+);/g, (whole, digits: string) => {
      const code = Number.parseInt(digits, 10);
      return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > MAX_LABEL_CHARS ? `${text.slice(0, MAX_LABEL_CHARS - 1)}…` : text;
}

/**
 * Diagram source as statement lines: frontmatter (`--- title: … ---`)
 * and `%%{init: …}%%` directives dropped, comments stripped, CRLF
 * normalised. Null when the source is past the size cap — a diagram
 * that big is a document, and the source view says so honestly.
 */
export function diagramLines(source: string): string[] | null {
  if (source.length > MAX_SOURCE_CHARS) return null;
  let lines = source.replace(/\r\n?/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.trim().length > 0);
  if (first !== -1 && (lines[first] ?? "").trim() === "---") {
    const close = lines.findIndex((line, index) => index > first && line.trim() === "---");
    if (close === -1) return null;
    lines = lines.slice(close + 1);
  }
  return lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("%%"));
}

/** Split one line into `;`-separated statements, respecting quotes/brackets. */
export function splitStatements(line: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let inPipeLabel = false;
  let current = "";
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i] ?? "";
    if (char === '"') quoted = !quoted;
    if (!quoted) {
      // A `|label|` edge label may contain `;` (the #35; entity does).
      if (char === "|" && depth === 0) inPipeLabel = !inPipeLabel;
      if (char === "[" || char === "(" || char === "{") depth += 1;
      if (char === "]" || char === ")" || char === "}") depth = Math.max(0, depth - 1);
      // An inline comment runs to the end of the line.
      if (char === "%" && line[i + 1] === "%") break;
      if (char === ";" && depth === 0 && !inPipeLabel) {
        parts.push(current.trim());
        current = "";
        continue;
      }
    }
    current += char;
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts.filter((part) => part.length > 0);
}

/** Layer nodes by longest path from a source; cycles stop at the visited edge. */
export function layoutFlowchart(
  direction: FlowDirection,
  nodes: ReadonlyMap<string, RawFlowNode>,
  edges: readonly FlowEdge[],
): Flowchart | null {
  if (nodes.size === 0 || nodes.size > MAX_FLOW_NODES || edges.length > MAX_FLOW_EDGES) return null;
  const layerOf = new Map<string, number>();
  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    const from = edge.reverseLayout === true ? edge.to : edge.from;
    const to = edge.reverseLayout === true ? edge.from : edge.to;
    const list = incoming.get(to) ?? [];
    list.push(from);
    incoming.set(to, list);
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

