/**
 * A small, safe mermaid flowchart subset for chat answers (ledger C10),
 * without a dependency: `flowchart`/`graph` with the node shapes and
 * arrows models actually emit, laid out by mermaid-shared.ts and drawn
 * as SVG. Subgraphs and click actions refuse whole; styling directives
 * are cosmetic and ignored.
 */
import {
  MAX_FLOW_EDGES,
  MAX_FLOW_NODES,
  cleanLabel,
  diagramLines,
  layoutFlowchart,
  splitStatements,
  type FlowDirection,
  type FlowEdge,
  type FlowShape,
  type Flowchart,
  type RawFlowNode,
} from "./mermaid-shared.js";

export type { FlowDirection, FlowEdge, FlowNode, FlowShape, Flowchart } from "./mermaid-shared.js";

/** Node shapes by their delimiters, longest first so `[[` beats `[`. */
const SHAPES: readonly { open: string; close: string; shape: FlowShape }[] = [
  { open: "(((", close: ")))", shape: "circle" },
  { open: "((", close: "))", shape: "circle" },
  { open: "([", close: "])", shape: "stadium" },
  { open: "[[", close: "]]", shape: "subroutine" },
  { open: "[(", close: ")]", shape: "cylinder" },
  { open: "{{", close: "}}", shape: "hexagon" },
  { open: "[/", close: "/]", shape: "parallelogram" },
  { open: "[\\", close: "\\]", shape: "parallelogram" },
  { open: "[/", close: "\\]", shape: "trapezoid" },
  { open: "[\\", close: "/]", shape: "trapezoid" },
  { open: "{", close: "}", shape: "diamond" },
  { open: "[", close: "]", shape: "box" },
  { open: "(", close: ")", shape: "round" },
  { open: ">", close: "]", shape: "asymmetric" },
];

function parseNodeRef(
  text: string,
  nodes: Map<string, RawFlowNode>,
): { id: string; rest: string } | null {
  const idMatch = /^([A-Za-z0-9_-]+)/.exec(text);
  if (idMatch === null) return null;
  const id = idMatch[1] ?? "";
  let rest = text.slice(id.length);
  let label: string | undefined;
  let shape: FlowShape = "box";
  for (const candidate of SHAPES) {
    if (!rest.startsWith(candidate.open)) continue;
    const body = rest.slice(candidate.open.length);
    // A quoted label may itself contain the closing delimiter.
    const quoted = /^"([^"]*)"/.exec(body);
    if (quoted !== null && body.slice(quoted[0].length).startsWith(candidate.close)) {
      label = quoted[1] ?? "";
      shape = candidate.shape;
      rest = body.slice(quoted[0].length + candidate.close.length);
      break;
    }
    const closeAt = body.indexOf(candidate.close);
    if (closeAt === -1) continue;
    label = body.slice(0, closeAt);
    shape = candidate.shape;
    rest = body.slice(closeAt + candidate.close.length);
    break;
  }
  // A styling class (`A:::highlight`) is cosmetic; skip it.
  const classMatch = /^:::[A-Za-z0-9_-]+/.exec(rest);
  if (classMatch !== null) rest = rest.slice(classMatch[0].length);
  const existing = nodes.get(id);
  if (label !== undefined && cleanLabel(label).length > 0) {
    nodes.set(id, { label: cleanLabel(label), shape });
  } else if (existing === undefined) {
    nodes.set(id, { label: id, shape });
  }
  return { id, rest: rest.trim() };
}

/** `A & B` — every node an edge touches on one side. */
function parseNodeGroup(
  text: string,
  nodes: Map<string, RawFlowNode>,
): { ids: string[]; rest: string } | null {
  const first = parseNodeRef(text, nodes);
  if (first === null) return null;
  const ids = [first.id];
  let rest = first.rest;
  while (rest.startsWith("&")) {
    const next = parseNodeRef(rest.slice(1).trim(), nodes);
    if (next === null) return null;
    ids.push(next.id);
    rest = next.rest;
  }
  return { ids, rest };
}

interface ParsedEdge {
  label: string;
  dashed: boolean;
  arrow: boolean;
  both: boolean;
  rest: string;
}

/**
 * Arrows: `-->`, `---`, `--`, `-.->`, `-.-`, `==>`, `===`, `--x`, `--o`,
 * `x--x`, `o--o`, `<-->`, longer spellings (`---->`), a `|label|` after
 * any of them, and the text-label spellings `-- label -->`,
 * `-. label .->`, `== label ==>`.
 */
function parseEdge(text: string): ParsedEdge | null {
  const textLabel = /^(--|-\.|==)\s+(.+?)\s+(-->|---|-\.->|\.->|-\.-|\.-|==>|===)(?:\|([^|]*)\|)?/.exec(text);
  if (textLabel !== null) {
    const arrowKind = textLabel[3] ?? "-->";
    return {
      label: cleanLabel(textLabel[4] ?? textLabel[2] ?? ""),
      dashed: (textLabel[1] ?? "").includes("."),
      arrow: arrowKind.endsWith(">"),
      both: false,
      rest: text.slice(textLabel[0].length).trim(),
    };
  }
  const match =
    /^(<-->|<==>|x--x|o--o|-{2,}>|-{3,}|-{2,}[xo]|-\.+->|-\.+-|={2,}>|={3,}|--)(?:\|([^|]*)\|)?/.exec(text);
  if (match === null) return null;
  const kind = match[1] ?? "-->";
  return {
    label: cleanLabel(match[2] ?? ""),
    dashed: kind.includes("."),
    arrow: kind.endsWith(">") || kind.endsWith("x") || kind.endsWith("o"),
    both: kind.startsWith("<") || kind === "x--x" || kind === "o--o",
    rest: text.slice(match[0].length).trim(),
  };
}

/**
 * Parse a mermaid flowchart. Null means "not the supported subset" — the
 * caller falls back to showing the source, so nothing is silently lost.
 */
export function parseFlowchart(source: string): Flowchart | null {
  const lines = diagramLines(source);
  if (lines === null) return null;
  const header = lines[0] ?? "";
  const headerMatch = /^(?:flowchart|graph)(?:\s+(TD|TB|BT|LR|RL))?\s*;?$/.exec(header);
  if (headerMatch === null) return null;
  const direction: FlowDirection =
    headerMatch[1] === "LR" || headerMatch[1] === "RL" ? "right" : "down";
  const reversed = headerMatch[1] === "BT" || headerMatch[1] === "RL";

  const nodes = new Map<string, RawFlowNode>();
  const edges: FlowEdge[] = [];
  for (const line of lines.slice(1)) {
    for (const statement of splitStatements(line)) {
      // Styling is cosmetic and ignored; grouping and click actions
      // carry meaning the drawing cannot show, so they refuse whole.
      if (/^(classDef|class|style|linkStyle)\b/.test(statement)) continue;
      if (/^(subgraph|end|click|direction)\b/.test(statement)) return null;
      const first = parseNodeGroup(statement, nodes);
      if (first === null) return null;
      let fromIds = first.ids;
      let rest = first.rest;
      while (rest.length > 0) {
        const edge = parseEdge(rest);
        if (edge === null) return null;
        const next = parseNodeGroup(edge.rest, nodes);
        if (next === null) return null;
        for (const from of fromIds) {
          for (const to of next.ids) {
            edges.push({
              from: reversed ? to : from,
              to: reversed ? from : to,
              label: edge.label,
              dashed: edge.dashed,
              arrow: edge.arrow,
              ...(edge.both ? { both: true } : {}),
            });
          }
        }
        fromIds = next.ids;
        rest = next.rest;
        if (edges.length > MAX_FLOW_EDGES || nodes.size > MAX_FLOW_NODES) return null;
      }
    }
  }
  return layoutFlowchart(direction, nodes, edges);
}
