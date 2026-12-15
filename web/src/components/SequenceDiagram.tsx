import type { ReactElement } from "react";
import { parseSequence } from "../mermaid-sequence.js";

/**
 * A mermaid sequence diagram as SVG (ledger C10): actor boxes,
 * lifelines, labelled arrows (dashed for replies), self-messages as
 * loops, notes as boxes over the lifelines they name. Null outside the
 * supported subset — the caller shows the source instead.
 */

const PAD = 16;
const GAP_X = 36;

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
      <svg viewBox={`0 0 ${String(width)} ${String(height)}`} className="md__diagram-svg" aria-hidden="true" focusable="false">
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
          if (step.kind === "block") {
            return (
              <g key={index}>
                <line x1={PAD} y1={y} x2={width - PAD} y2={y} className="md__diagram-edge" strokeDasharray="2 4" />
                <text x={PAD + 4} y={y - 5} className="md__diagram-edgelabel">
                  {step.label.length > 56 ? `${step.label.slice(0, 55)}…` : step.label}
                </text>
              </g>
            );
          }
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
