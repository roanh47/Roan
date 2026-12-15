import type { ReactElement } from "react";
// The spec shape and number formatting live in the core, next to the chart
// tool that produces them; this file only draws.
import { formatNumber, type ChartSpec } from "../../../src/charts/spec.js";

/**
 * Catppuccin accent colours following the chosen flavour;
 * the table below carries the numbers.
 *
 * A chart spec drawn as hand-rolled SVG — bar, line or pie, no chart library
 * and no dependency. The numbers are also a real table under the drawing, so
 * the data survives screen readers, narrow screens and a spec a pie cannot
 * honestly draw (negative or all-zero values fall back to the table alone).
 */

export const CHART_COLORS = [
  "var(--ctp-blue)",
  "var(--ctp-peach)",
  "var(--ctp-green)",
  "var(--ctp-yellow)",
  "var(--ctp-mauve)",
  "var(--ctp-teal)",
  "var(--ctp-pink)",
  "var(--ctp-sky)",
] as const;

const WIDTH = 560;
const HEIGHT = 260;
const PAD = { top: 16, right: 16, bottom: 36, left: 48 };

export interface BarRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly label: string;
  readonly value: number;
  readonly color: string;
}

function scale(values: readonly number[]): { min: number; max: number } {
  let min = Math.min(0, ...values);
  let max = Math.max(0, ...values);
  if (min === max) max = min + 1;
  return { min, max };
}

function yFor(value: number, min: number, max: number): number {
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  return PAD.top + plotHeight - ((value - min) / (max - min)) * plotHeight;
}

export function barRects(spec: ChartSpec): BarRect[] {
  const { min, max } = scale(spec.values);
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const slot = plotWidth / spec.values.length;
  const barWidth = Math.max(2, slot * 0.62);
  const zeroY = yFor(0, min, max);
  return spec.values.map((value, index) => {
    const y = yFor(value, min, max);
    return {
      x: PAD.left + slot * index + (slot - barWidth) / 2,
      y: Math.min(y, zeroY),
      width: barWidth,
      height: Math.max(1, Math.abs(zeroY - y)),
      label: spec.labels[index] ?? "",
      value,
      color: CHART_COLORS[index % CHART_COLORS.length] ?? CHART_COLORS[0],
    };
  });
}

export function linePoints(spec: ChartSpec): { x: number; y: number; label: string; value: number }[] {
  const { min, max } = scale(spec.values);
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const step = spec.values.length > 1 ? plotWidth / (spec.values.length - 1) : 0;
  return spec.values.map((value, index) => ({
    x: spec.values.length > 1 ? PAD.left + step * index : PAD.left + plotWidth / 2,
    y: yFor(value, min, max),
    label: spec.labels[index] ?? "",
    value,
  }));
}

export interface PieSlice {
  readonly path: string;
  readonly label: string;
  readonly value: number;
  readonly share: number;
  readonly color: string;
}

/** Pie slices, or null when a pie would lie (negative values, zero total). */
export function pieSlices(spec: ChartSpec): PieSlice[] | null {
  if (spec.values.some((value) => value < 0)) return null;
  const total = spec.values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return null;
  const cx = WIDTH / 2;
  const cy = HEIGHT / 2;
  const radius = Math.min(WIDTH, HEIGHT) / 2 - 24;
  const point = (angle: number): [number, number] => [
    cx + radius * Math.cos(angle),
    cy + radius * Math.sin(angle),
  ];
  let angle = -Math.PI / 2;
  return spec.values.map((value, index) => {
    const share = value / total;
    const sweep = share * Math.PI * 2;
    const [x1, y1] = point(angle);
    const [x2, y2] = point(angle + sweep);
    const largeArc = sweep > Math.PI ? 1 : 0;
    // A full circle cannot be one arc; two halves draw it honestly.
    const path =
      share >= 1
        ? `M ${String(cx - radius)} ${String(cy)} A ${String(radius)} ${String(radius)} 0 1 1 ${String(cx + radius)} ${String(cy)} A ${String(radius)} ${String(radius)} 0 1 1 ${String(cx - radius)} ${String(cy)} Z`
        : `M ${String(cx)} ${String(cy)} L ${String(x1)} ${String(y1)} A ${String(radius)} ${String(radius)} 0 ${String(largeArc)} 1 ${String(x2)} ${String(y2)} Z`;
    angle += sweep;
    return {
      path,
      label: spec.labels[index] ?? "",
      value,
      share,
      color: CHART_COLORS[index % CHART_COLORS.length] ?? CHART_COLORS[0],
    };
  });
}

function Axes({ spec }: { spec: ChartSpec }): ReactElement {
  const { min, max } = scale(spec.values);
  const zeroY = yFor(0, min, max);
  return (
    <g className="chart__axes">
      <line x1={PAD.left} y1={zeroY} x2={WIDTH - PAD.right} y2={zeroY} />
      <text x={PAD.left - 6} y={yFor(max, min, max) + 4} textAnchor="end">
        {formatNumber(max)}
      </text>
      {min < 0 ? (
        <text x={PAD.left - 6} y={yFor(min, min, max) + 4} textAnchor="end">
          {formatNumber(min)}
        </text>
      ) : null}
    </g>
  );
}

function Drawing({ spec }: { spec: ChartSpec }): ReactElement | null {
  if (spec.type === "pie") {
    const slices = pieSlices(spec);
    if (slices === null) return null;
    return (
      <svg
        className="chart__svg"
        viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
        role="img"
        aria-label={spec.title || "Pie chart"}
      >
        {slices.map((slice, index) => (
          <path key={index} d={slice.path} fill={slice.color} className="chart__slice">
            <title>{`${slice.label}: ${formatNumber(slice.value)} (${String(Math.round(slice.share * 100))}%)`}</title>
          </path>
        ))}
      </svg>
    );
  }
  if (spec.type === "line") {
    const points = linePoints(spec);
    const polyline = points.map((point) => `${String(point.x)},${String(point.y)}`).join(" ");
    return (
      <svg
        className="chart__svg"
        viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
        role="img"
        aria-label={spec.title || "Line chart"}
      >
        <Axes spec={spec} />
        <polyline points={polyline} className="chart__line" fill="none" stroke={CHART_COLORS[0]} />
        {points.map((point, index) => (
          <g key={index}>
            <circle cx={point.x} cy={point.y} r={3.5} fill={CHART_COLORS[0]}>
              <title>{`${point.label}: ${formatNumber(point.value)}`}</title>
            </circle>
            <text x={point.x} y={HEIGHT - 12} textAnchor="middle" className="chart__label">
              {point.label}
            </text>
          </g>
        ))}
      </svg>
    );
  }
  const bars = barRects(spec);
  return (
    <svg
      className="chart__svg"
      viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
      role="img"
      aria-label={spec.title || "Bar chart"}
    >
      <Axes spec={spec} />
      {bars.map((bar, index) => (
        <g key={index}>
          <rect x={bar.x} y={bar.y} width={bar.width} height={bar.height} fill={bar.color}>
            <title>{`${bar.label}: ${formatNumber(bar.value)}`}</title>
          </rect>
          <text x={bar.x + bar.width / 2} y={HEIGHT - 12} textAnchor="middle" className="chart__label">
            {bar.label}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** The chart plus its table: the drawing for eyes, the numbers for everyone. */
export function Chart({ spec }: { spec: ChartSpec }): ReactElement {
  const drawing = <Drawing spec={spec} />;
  const drawable = spec.type !== "pie" || pieSlices(spec) !== null;
  return (
    <figure className="chart">
      {spec.title.length > 0 ? <figcaption className="chart__title">{spec.title}</figcaption> : null}
      {drawable ? drawing : <p className="chart__note">A pie cannot draw these values; the table is the chart.</p>}
      <table className="chart__table">
        <thead>
          <tr>
            <th scope="col">label</th>
            <th scope="col">value</th>
          </tr>
        </thead>
        <tbody>
          {spec.values.map((value, index) => (
            <tr key={index}>
              <td>{spec.labels[index] ?? ""}</td>
              <td>{formatNumber(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
