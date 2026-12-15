import {
  MAX_FLOW_EDGES,
  MAX_FLOW_NODES,
  cleanLabel,
  diagramLines,
  layoutFlowchart,
  splitStatements,
  type FlowDirection,
  type FlowEdge,
  type Flowchart,
  type RawFlowNode,
} from "./mermaid-shared.js";
import { parseFlowchart } from "./mermaid.js";

/**
 * State and class diagram subsets (ledger C10), parsed onto the same
 * laid-out node/edge shape as flowcharts so one SVG renderer draws all
 * three. Composite states, namespaces and notes refuse whole — their
 * grouping is meaning the flat drawing cannot show — while styling
 * directives are cosmetic and ignored, as in flowcharts.
 */

function directionOf(statement: string): FlowDirection | null {
  const match = /^direction\s+(LR|RL|TD|TB|BT)$/.exec(statement);
  if (match === null) return null;
  return match[1] === "LR" || match[1] === "RL" ? "right" : "down";
}

const STYLING = /^(classDef|class|style|linkStyle|cssClass)\b/;

/**
 * `stateDiagram-v2` / `stateDiagram`: transitions with labels, `[*]`
 * start/end, `state "Label" as id`, `<<choice>>`/`<<fork>>`/`<<join>>`
 * stereotypes, and a `direction` line.
 */
export function parseStateDiagram(source: string): Flowchart | null {
  const lines = diagramLines(source);
  if (lines === null) return null;
  if (!/^stateDiagram(?:-v2)?\s*;?$/.test(lines[0] ?? "")) return null;
  let direction: FlowDirection = "down";
  const nodes = new Map<string, RawFlowNode>();
  const edges: FlowEdge[] = [];
  const ensure = (id: string): string => {
    // [*] is start as a source and end as a target; they are different
    // nodes or every diagram would be one big cycle.
    if (!nodes.has(id)) {
      nodes.set(id, {
        label: id === "__start" ? "●" : id === "__end" ? "◉" : id,
        shape: id.startsWith("__") ? "circle" : "box",
      });
    }
    return id;
  };
  const ref = (raw: string, isSource: boolean): string =>
    ensure(raw === "[*]" ? (isSource ? "__start" : "__end") : raw);
  for (const line of lines.slice(1)) {
    for (const statement of splitStatements(line)) {
      if (STYLING.test(statement)) continue;
      const dir = directionOf(statement);
      if (dir !== null) {
        direction = dir;
        continue;
      }
      if (statement === "--" || /^(note|end note|click)\b/.test(statement)) return null;
      const declared =
        /^state\s+(?:"([^"]*)"\s+as\s+)?([A-Za-z0-9_-]+)(?:\s+<<(\w+)>>)?\s*(\{)?$/.exec(statement);
      if (declared !== null) {
        if (declared[4] === "{") return null; // composite state: grouping
        const id = ensure(declared[2] ?? "");
        const stereotype = (declared[3] ?? "").toLowerCase();
        nodes.set(id, {
          label: cleanLabel(declared[1] ?? id),
          shape: stereotype === "choice" ? "diamond" : "box",
        });
        continue;
      }
      const transition =
        /^(\[\*\]|[A-Za-z0-9_-]+)(?:::[\w-]+)?\s*-->\s*(\[\*\]|[A-Za-z0-9_-]+)(?:::[\w-]+)?\s*(?::\s*(.*))?$/.exec(
          statement,
        );
      if (transition !== null) {
        edges.push({
          from: ref(transition[1] ?? "", true),
          to: ref(transition[2] ?? "", false),
          label: cleanLabel(transition[3] ?? ""),
          dashed: false,
          arrow: true,
        });
        if (edges.length > MAX_FLOW_EDGES || nodes.size > MAX_FLOW_NODES) return null;
        continue;
      }
      // A bare state name declares it.
      if (/^[A-Za-z0-9_-]+(?:::[\w-]+)?$/.test(statement)) {
        ensure(statement.replace(/:::.*$/, ""));
        continue;
      }
      return null;
    }
  }
  return layoutFlowchart(direction, nodes, edges);
}

/** Relation arrows and what they mean for layout direction. */
const RELATIONS: readonly { token: string; flip: boolean; dashed: boolean }[] = [
  { token: "<|--", flip: true, dashed: false },
  { token: "--|>", flip: false, dashed: false },
  { token: "<|..", flip: true, dashed: true },
  { token: "..|>", flip: false, dashed: true },
  { token: "*--", flip: false, dashed: false },
  { token: "--*", flip: true, dashed: false },
  { token: "o--", flip: false, dashed: false },
  { token: "--o", flip: true, dashed: false },
  { token: "-->", flip: false, dashed: false },
  { token: "<--", flip: true, dashed: false },
  { token: "..>", flip: false, dashed: true },
  { token: "<..", flip: true, dashed: true },
  { token: "--", flip: false, dashed: false },
  { token: "..", flip: false, dashed: true },
];

/**
 * `classDiagram`: classes (with member blocks, annotations and generic
 * `~T~` names), inheritance/composition/aggregation/association/
 * dependency relations with cardinalities and labels. Members are read
 * and set aside — the box carries the class name; a members list in a
 * 150px box would be a wall, and the source stays one toggle away.
 */
export function parseClassDiagram(source: string): Flowchart | null {
  const lines = diagramLines(source);
  if (lines === null) return null;
  if (!/^classDiagram\s*;?$/.test(lines[0] ?? "")) return null;
  let direction: FlowDirection = "down";
  const nodes = new Map<string, RawFlowNode>();
  const edges: FlowEdge[] = [];
  const ensure = (id: string): string => {
    if (!nodes.has(id)) nodes.set(id, { label: id.replace(/~([^~]+)~/g, "<$1>"), shape: "box" });
    return id;
  };
  let inClassBlock = false;
  for (const line of lines.slice(1)) {
    if (inClassBlock) {
      if (line === "}") inClassBlock = false;
      continue; // member lines, annotations: read, not drawn
    }
    for (const statement of splitStatements(line)) {
      // `class Foo` declares here, so the flowchart styling word `class`
      // is not styling in this parser.
      if (/^(classDef|style|linkStyle|cssClass)\b/.test(statement)) continue;
      const dir = directionOf(statement);
      if (dir !== null) {
        direction = dir;
        continue;
      }
      if (/^(namespace|note|click|link)\b/.test(statement)) return null;
      if (/^<<[\w\s]+>>$/.test(statement)) continue; // standalone annotation
      const declared =
        /^class\s+([A-Za-z0-9_~-]+)(?:\["([^"]*)"\])?(?:::[\w-]+)?\s*(\{)?$/.exec(statement);
      if (declared !== null) {
        const id = ensure(declared[1] ?? "");
        if (declared[2] !== undefined) nodes.set(id, { label: cleanLabel(declared[2]), shape: "box" });
        if (declared[3] === "{") inClassBlock = true;
        continue;
      }
      // `Foo : +member` declares a member outside the block.
      const member = /^([A-Za-z0-9_~-]+)\s*:\s*\S/.exec(statement);
      const relation = parseRelation(statement);
      if (relation !== null) {
        const from = ensure(relation.from);
        const to = ensure(relation.to);
        edges.push({
          from: relation.flip ? to : from,
          to: relation.flip ? from : to,
          label: relation.label,
          dashed: relation.dashed,
          arrow: true,
          ...(relation.flip ? { reverseLayout: true } : {}),
        });
        if (edges.length > MAX_FLOW_EDGES || nodes.size > MAX_FLOW_NODES) return null;
        continue;
      }
      if (member !== null) {
        ensure(member[1] ?? "");
        continue;
      }
      return null;
    }
  }
  if (inClassBlock) return null;
  return layoutFlowchart(direction, nodes, edges);
}

function parseRelation(
  statement: string,
): { from: string; to: string; label: string; flip: boolean; dashed: boolean } | null {
  for (const relation of RELATIONS) {
    const at = statement.indexOf(relation.token);
    if (at === -1) continue;
    // `Foo--Bar` is a plain link, not aggregation: the o/* end of a
    // relation must not be glued to a class name.
    const before = statement[at - 1] ?? " ";
    const after = statement[at + relation.token.length] ?? " ";
    if (/^[o*]/.test(relation.token) && /[A-Za-z0-9_]/.test(before)) continue;
    if (/[o*]$/.test(relation.token) && /[A-Za-z0-9_]/.test(after)) continue;
    const left = statement.slice(0, at).trim();
    const right = statement.slice(at + relation.token.length).trim();
    const leftMatch = /^([A-Za-z0-9_~-]+)(?:\s+"[^"]*")?$/.exec(left);
    const rightMatch = /^(?:"[^"]*"\s+)?([A-Za-z0-9_~-]+)\s*(?::\s*(.*))?$/.exec(right);
    if (leftMatch === null || rightMatch === null) return null;
    return {
      from: leftMatch[1] ?? "",
      to: rightMatch[1] ?? "",
      label: cleanLabel(rightMatch[2] ?? ""),
      flip: relation.flip,
      dashed: relation.dashed,
    };
  }
  return null;
}

/** Any flowchart-shaped diagram: flowchart, state or class. */
export function parseDiagram(source: string): Flowchart | null {
  return parseFlowchart(source) ?? parseStateDiagram(source) ?? parseClassDiagram(source);
}
