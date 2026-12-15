import type { ReactElement } from "react";
import type { FlowNode } from "../mermaid.js";
import { parseDiagram } from "../mermaid-state-class.js";

export { MathSpan } from "./MathSpan.js";

/**
 * Mermaid rendering for chat answers (ledger C10): flowchart, state and
 * class diagrams become SVG. Unsupported input never disappears — the
 * caller keeps the source visible.
 */

const NODE_W = 150;
const NODE_H = 44;
const GAP_X = 36;
const GAP_Y = 44;
const PAD = 16;

function nodeCenter(
  node: FlowNode,
  direction: "down" | "right",
  widest: number,
  inLayer: number,
): { x: number; y: number } {
  // Centre each layer against the widest one so the diagram reads as a tree.
  if (direction === "down") {
    const layerWidth = widest * NODE_W + (widest - 1) * GAP_X;
    return {
      x: PAD + layerWidth / 2 + (node.slot - (inLayer - 1) / 2) * (NODE_W + GAP_X),
      y: PAD + node.layer * (NODE_H + GAP_Y) + NODE_H / 2,
    };
  }
  const layerHeight = widest * NODE_H + (widest - 1) * GAP_Y;
  return {
    x: PAD + node.layer * (NODE_W + GAP_X) + NODE_W / 2,
    y: PAD + layerHeight / 2 + (node.slot - (inLayer - 1) / 2) * (NODE_H + GAP_Y),
  };
}

function NodeShape({ node, cx, cy }: { node: FlowNode; cx: number; cy: number }): ReactElement {
  const x = cx - NODE_W / 2;
  const y = cy - NODE_H / 2;
  const points = (pairs: readonly (readonly [number, number])[]): string =>
    pairs.map(([px, py]) => `${String(px)},${String(py)}`).join(" ");
  switch (node.shape) {
    case "diamond":
      return <polygon points={points([[cx, y], [x + NODE_W, cy], [cx, y + NODE_H], [x, cy]])} className="md__diagram-node" />;
    case "circle":
      return <ellipse cx={cx} cy={cy} rx={NODE_W / 2} ry={NODE_H / 2} className="md__diagram-node" />;
    case "hexagon":
      return <polygon points={points([[x + 18, y], [x + NODE_W - 18, y], [x + NODE_W, cy], [x + NODE_W - 18, y + NODE_H], [x + 18, y + NODE_H], [x, cy]])} className="md__diagram-node" />;
    case "parallelogram":
      return <polygon points={points([[x + 16, y], [x + NODE_W, y], [x + NODE_W - 16, y + NODE_H], [x, y + NODE_H]])} className="md__diagram-node" />;
    case "trapezoid":
      return <polygon points={points([[x + 16, y], [x + NODE_W - 16, y], [x + NODE_W, y + NODE_H], [x, y + NODE_H]])} className="md__diagram-node" />;
    case "asymmetric":
      return <polygon points={points([[x, y], [x + NODE_W - 14, y], [x + NODE_W, cy], [x + NODE_W - 14, y + NODE_H], [x, y + NODE_H], [x + 14, cy]])} className="md__diagram-node" />;
    case "subroutine":
      return (
        <g>
          <rect x={x} y={y} width={NODE_W} height={NODE_H} rx={8} className="md__diagram-node" />
          <line x1={x + 10} y1={y} x2={x + 10} y2={y + NODE_H} className="md__diagram-edge" />
          <line x1={x + NODE_W - 10} y1={y} x2={x + NODE_W - 10} y2={y + NODE_H} className="md__diagram-edge" />
        </g>
      );
    case "cylinder":
      return (
        <g>
          <rect x={x} y={y} width={NODE_W} height={NODE_H} rx={NODE_H / 2} className="md__diagram-node" />
          <ellipse cx={cx} cy={y + 7} rx={NODE_W / 2 - 12} ry={7} className="md__diagram-node" />
        </g>
      );
    default:
      return (
        <rect
          x={x} y={y} width={NODE_W} height={NODE_H}
          rx={node.shape === "round" || node.shape === "stadium" ? NODE_H / 2 : 8}
          className="md__diagram-node"
        />
      );
  }
}

/**
 * A mermaid flowchart, state or class diagram as SVG, or null when the
 * source is outside the supported subset (the caller shows the source).
 */
export function MermaidDiagram({ source }: { source: string }): ReactElement | null {
  const chart = parseDiagram(source);
  if (chart === null) return null;
  const down = chart.direction === "down";
  const width = down
    ? PAD * 2 + chart.widest * NODE_W + (chart.widest - 1) * GAP_X
    : PAD * 2 + chart.layers * NODE_W + (chart.layers - 1) * GAP_X;
  const height = down
    ? PAD * 2 + chart.layers * NODE_H + (chart.layers - 1) * GAP_Y
    : PAD * 2 + chart.widest * NODE_H + (chart.widest - 1) * GAP_Y;
  const byId = new Map(chart.nodes.map((node) => [node.id, node]));
  const layerCounts = new Map<number, number>();
  for (const node of chart.nodes) layerCounts.set(node.layer, (layerCounts.get(node.layer) ?? 0) + 1);
  const centerOf = (node: FlowNode): { x: number; y: number } =>
    nodeCenter(node, chart.direction, chart.widest, layerCounts.get(node.layer) ?? 1);
  const summary = chart.nodes.map((node) => node.label).join(", ");
  return (
    <figure className="md__diagram" role="img" aria-label={`Diagram: ${summary}`}>
      <svg viewBox={`0 0 ${String(width)} ${String(height)}`} className="md__diagram-svg" aria-hidden="true" focusable="false">
        <defs>
          <marker id="roan-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="md__diagram-arrow" />
          </marker>
        </defs>
        {chart.edges.map((edge, index) => {
          const from = byId.get(edge.from);
          const to = byId.get(edge.to);
          if (from === undefined || to === undefined) return null;
          const a = centerOf(from);
          const b = centerOf(to);
          const x1 = down ? a.x : a.x + NODE_W / 2;
          const y1 = down ? a.y + NODE_H / 2 : a.y;
          const x2 = down ? b.x : b.x - NODE_W / 2;
          const y2 = down ? b.y - NODE_H / 2 : b.y;
          const label =
            edge.label.length > 32 ? `${edge.label.slice(0, 31)}…` : edge.label;
          if (edge.from === edge.to) {
            return (
              <g key={index}>
                <path
                  d={`M ${String(a.x + NODE_W / 2 - 12)} ${String(a.y - NODE_H / 2)} c 34 -26 34 26 12 ${String(NODE_H / 2 + 12)}`}
                  fill="none"
                  className="md__diagram-edge"
                  strokeDasharray={edge.dashed ? "5 4" : undefined}
                  markerEnd={edge.arrow ? "url(#roan-arrow)" : undefined}
                />
                {label.length > 0 ? (
                  <text x={a.x + NODE_W / 2 + 30} y={a.y - NODE_H / 2 - 8} className="md__diagram-edgelabel" textAnchor="middle">
                    {label}
                  </text>
                ) : null}
              </g>
            );
          }
          return (
            <g key={index}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                className="md__diagram-edge"
                strokeDasharray={edge.dashed ? "5 4" : undefined}
                markerStart={edge.both === true ? "url(#roan-arrow)" : undefined}
                markerEnd={edge.arrow ? "url(#roan-arrow)" : undefined}
              />
              {label.length > 0 ? (
                <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 4} className="md__diagram-edgelabel" textAnchor="middle">
                  {label}
                </text>
              ) : null}
            </g>
          );
        })}
        {chart.nodes.map((node) => {
          const center = centerOf(node);
          return (
            <g key={node.id}>
              <NodeShape node={node} cx={center.x} cy={center.y} />
              <text x={center.x} y={center.y} className="md__diagram-label" textAnchor="middle" dominantBaseline="central">
                {node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label}
              </text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}
