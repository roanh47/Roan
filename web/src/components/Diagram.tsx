import type { ReactElement } from "react";
import { mathText, parseMath, type MathNode } from "../math.js";
import { parseFlowchart, parseSequence, type FlowNode } from "../mermaid.js";

/**
 * Math and mermaid rendering for chat answers (ledger C09/C10). Both are
 * hand-rolled subsets with no dependency: math becomes styled text nodes,
 * a flowchart becomes SVG. Unsupported input never disappears — the caller
 * keeps the source visible.
 */

function MathTree({ node }: { node: MathNode }): ReactElement {
  switch (node.kind) {
    case "text":
      return <span>{node.text}</span>;
    case "row":
      return (
        <>
          {node.children.map((child, index) => (
            <MathTree node={child} key={index} />
          ))}
        </>
      );
    case "sup":
      return (
        <span>
          <MathTree node={node.base} />
          <sup>
            <MathTree node={node.script} />
          </sup>
        </span>
      );
    case "sub":
      return (
        <span>
          <MathTree node={node.base} />
          <sub>
            <MathTree node={node.script} />
          </sub>
        </span>
      );
    case "frac":
      return (
        <span className="md__frac">
          <span className="md__frac-top">
            <MathTree node={node.top} />
          </span>
          <span className="md__frac-bottom">
            <MathTree node={node.bottom} />
          </span>
        </span>
      );
    case "sqrt":
      return (
        <span className="md__sqrt">
          √<span className="md__sqrt-body">
            <MathTree node={node.body} />
          </span>
        </span>
      );
  }
}

export function MathSpan({ source, display }: { source: string; display?: boolean }): ReactElement {
  const tree = parseMath(source);
  const label = mathText(tree);
  if (display === true) {
    return (
      <div className="md__math md__math--display" role="math" aria-label={label} title={source}>
        <MathTree node={tree} />
      </div>
    );
  }
  return (
    <span className="md__math" role="math" aria-label={label} title={source}>
      <MathTree node={tree} />
    </span>
  );
}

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

/**
 * A mermaid flowchart as SVG, or null when the source is outside the
 * supported subset (the caller then shows the source as code).
 */
export function MermaidDiagram({ source }: { source: string }): ReactElement | null {
  const chart = parseFlowchart(source);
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
      <svg viewBox={`0 0 ${String(width)} ${String(height)}`} className="md__diagram-svg">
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
          return (
            <g key={index}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                className="md__diagram-edge"
                strokeDasharray={edge.dashed ? "5 4" : undefined}
                markerEnd={edge.arrow ? "url(#roan-arrow)" : undefined}
              />
              {edge.label.length > 0 ? (
                <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 4} className="md__diagram-edgelabel" textAnchor="middle">
                  {edge.label}
                </text>
              ) : null}
            </g>
          );
        })}
        {chart.nodes.map((node) => {
          const center = centerOf(node);
          const x = center.x - NODE_W / 2;
          const y = center.y - NODE_H / 2;
          return (
            <g key={node.id}>
              {node.shape === "diamond" ? (
                <polygon
                  points={`${String(center.x)},${String(y)} ${String(x + NODE_W)},${String(center.y)} ${String(center.x)},${String(y + NODE_H)} ${String(x)},${String(center.y)}`}
                  className="md__diagram-node"
                />
              ) : node.shape === "circle" ? (
                <ellipse cx={center.x} cy={center.y} rx={NODE_W / 2} ry={NODE_H / 2} className="md__diagram-node" />
              ) : (
                <rect x={x} y={y} width={NODE_W} height={NODE_H} rx={node.shape === "round" ? NODE_H / 2 : 8} className="md__diagram-node" />
              )}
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

const ACTOR_W = 130;
const ACTOR_H = 36;
const STEP_H = 34;

/**
 * A mermaid sequence diagram as SVG: actor boxes, lifelines, labelled
 * arrows (dashed for replies), self-messages as loops, notes as boxes
 * over the lifelines they name. Null outside the supported subset.
 */
export function SequenceDiagramView({ source }: { source: string }): ReactElement | null {
  const diagram = parseSequence(source);
  if (diagram === null) return null;
  const width = PAD * 2 + diagram.actors.length * ACTOR_W + (diagram.actors.length - 1) * GAP_X;
  const height = PAD * 2 + ACTOR_H + diagram.steps.length * STEP_H + 8;
  const centerX = new Map(
    diagram.actors.map((actor, index) => [actor.id, PAD + index * (ACTOR_W + GAP_X) + ACTOR_W / 2]),
  );
  const summary = diagram.actors.map((actor) => actor.label).join(", ");
  return (
    <figure className="md__diagram" role="img" aria-label={`Sequence diagram: ${summary}`}>
      <svg viewBox={`0 0 ${String(width)} ${String(height)}`} className="md__diagram-svg">
        <defs>
          <marker id="roan-seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="md__diagram-arrow" />
          </marker>
        </defs>
        {diagram.actors.map((actor) => {
          const x = (centerX.get(actor.id) ?? PAD) - ACTOR_W / 2;
          return (
            <g key={actor.id}>
              <line
                x1={centerX.get(actor.id)}
                y1={PAD + ACTOR_H}
                x2={centerX.get(actor.id)}
                y2={height - PAD}
                className="md__diagram-edge"
                strokeDasharray="3 4"
              />
              <rect x={x} y={PAD} width={ACTOR_W} height={ACTOR_H} rx={8} className="md__diagram-node" />
              <text x={centerX.get(actor.id)} y={PAD + ACTOR_H / 2} className="md__diagram-label" textAnchor="middle" dominantBaseline="central">
                {actor.label.length > 20 ? `${actor.label.slice(0, 19)}…` : actor.label}
              </text>
            </g>
          );
        })}
        {diagram.steps.map((step, index) => {
          const y = PAD + ACTOR_H + 18 + index * STEP_H;
          const x1 = centerX.get(step.from) ?? PAD;
          const x2 = centerX.get(step.to) ?? PAD;
          if (step.kind === "note") {
            const left = Math.min(x1, x2) - ACTOR_W / 2 + 8;
            const noteWidth = Math.abs(x2 - x1) + ACTOR_W - 16;
            return (
              <g key={index}>
                <rect x={left} y={y - 13} width={noteWidth} height={26} rx={6} className="md__diagram-note" />
                <text x={left + noteWidth / 2} y={y} className="md__diagram-edgelabel" textAnchor="middle" dominantBaseline="central">
                  {step.label.length > 48 ? `${step.label.slice(0, 47)}…` : step.label}
                </text>
              </g>
            );
          }
          if (step.from === step.to) {
            return (
              <g key={index}>
                <path
                  d={`M ${String(x1)} ${String(y - 8)} h 34 v 14 h -34`}
                  fill="none"
                  className="md__diagram-edge"
                  strokeDasharray={step.dashed ? "5 4" : undefined}
                  markerEnd="url(#roan-seq-arrow)"
                />
                <text x={x1 + 40} y={y} className="md__diagram-edgelabel" dominantBaseline="central">
                  {step.label}
                </text>
              </g>
            );
          }
          return (
            <g key={index}>
              <line
                x1={x1}
                y1={y + 6}
                x2={x2}
                y2={y + 6}
                className="md__diagram-edge"
                strokeDasharray={step.dashed ? "5 4" : undefined}
                markerEnd="url(#roan-seq-arrow)"
              />
              {step.label.length > 0 ? (
                <text x={(x1 + x2) / 2} y={y - 4} className="md__diagram-edgelabel" textAnchor="middle">
                  {step.label.length > 44 ? `${step.label.slice(0, 43)}…` : step.label}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}
