import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { barRects, Chart, linePoints, pieSlices } from "./Chart.js";
import { buildRows } from "./Transcript.js";
import type { ChainEvent } from "../chain.js";
import type { ChartSpec } from "../../../src/charts/spec.js";

const bar: ChartSpec = { type: "bar", title: "Sales", labels: ["Jan", "Feb", "Mar"], values: [3, -1, 6] };
const line: ChartSpec = { type: "line", title: "Temp", labels: ["a", "b"], values: [1, 4] };
const pie: ChartSpec = { type: "pie", title: "Share", labels: ["x", "y"], values: [1, 3] };

describe("chart geometry", () => {
  test("bars scale to the max and hang below zero for negatives", () => {
    const rects = barRects(bar);
    expect(rects).toHaveLength(3);
    expect(rects[2]?.height).toBeGreaterThan(rects[0]?.height ?? 0);
    // The negative bar starts at the zero line, lower than the positive tops.
    expect(rects[1]?.y).toBeGreaterThan(rects[0]?.y ?? 0);
    expect(rects.every((rect) => rect.width > 0 && rect.height >= 1)).toBe(true);
  });

  test("line points rise with value", () => {
    const points = linePoints(line);
    expect(points).toHaveLength(2);
    expect(points[1]?.y).toBeLessThan(points[0]?.y ?? 0);
    expect(points[1]?.x).toBeGreaterThan(points[0]?.x ?? 0);
  });

  test("pie shares add up and dishonest pies are refused", () => {
    const slices = pieSlices(pie);
    expect(slices).toHaveLength(2);
    expect(slices?.[1]?.share).toBeCloseTo(0.75);
    expect(pieSlices({ ...pie, values: [2, -1] })).toBeNull();
    expect(pieSlices({ ...pie, values: [0, 0] })).toBeNull();
    expect(pieSlices({ ...pie, values: [5] })?.[0]?.share).toBe(1);
  });
});

describe("Chart rendering", () => {
  test("draws svg and always renders the table fallback", () => {
    const html = renderToStaticMarkup(createElement(Chart, { spec: bar }));
    expect(html).toContain("<svg");
    expect(html).toContain("<rect");
    expect(html).toContain("<table");
    expect(html).toContain("Jan");
    expect(html).toContain("Sales");
  });

  test("a pie that cannot draw falls back to the table with a note", () => {
    const html = renderToStaticMarkup(
      createElement(Chart, { spec: { ...pie, values: [2, -1] } }),
    );
    expect(html).not.toContain("<svg");
    expect(html).toContain("table is the chart");
    expect(html).toContain("<table");
  });

  test("line and pie render their shapes", () => {
    expect(renderToStaticMarkup(createElement(Chart, { spec: line }))).toContain("<polyline");
    expect(renderToStaticMarkup(createElement(Chart, { spec: pie }))).toContain("<path");
  });
});

describe("chart tool results in the transcript", () => {
  let seq = 0;
  const ev = (type: ChainEvent["type"], data: Record<string, unknown>): ChainEvent => {
    seq += 1;
    return { id: `e${String(seq)}`, seq, ts: seq, node: "pc", type, data, v: 1, chain: "c" };
  };

  test("a chart call plus result becomes a chart row, not folded steps", () => {
    const rows = buildRows(
      [
        ev("tool_call", { name: "chart", args: { type: "bar", title: "Sales", labels: ["Jan"], values: [3] } }),
        ev("tool_result", { name: "chart", ok: true, output: "| label | value |\n| Jan | 3 |" }),
        ev("tool_call", { name: "read_file", args: { path: "a" } }),
        ev("tool_result", { name: "read_file", ok: true, output: "text" }),
        ev("tool_call", { name: "read_file", args: { path: "b" } }),
        ev("tool_result", { name: "read_file", ok: true, output: "text" }),
        ev("tool_call", { name: "read_file", args: { path: "c" } }),
        ev("tool_result", { name: "read_file", ok: true, output: "text" }),
      ],
      "pc",
    );
    const chart = rows.find((row) => row.kind === "chart");
    expect(chart !== undefined && chart.kind === "chart" ? chart.spec.title : null).toBe("Sales");
    expect(chart !== undefined && chart.kind === "chart" ? chart.output : "").toContain("| Jan | 3 |");
  });

  test("a failed chart call stays an ordinary tool row", () => {
    const rows = buildRows(
      [
        ev("tool_call", { name: "chart", args: { type: "bar", title: "x", labels: [], values: [] } }),
        ev("tool_result", { name: "chart", ok: false, output: "chart spec: needs at least one point" }),
      ],
      "pc",
    );
    expect(rows.some((row) => row.kind === "chart")).toBe(false);
    expect(rows.some((row) => row.kind === "tool")).toBe(true);
  });
});
