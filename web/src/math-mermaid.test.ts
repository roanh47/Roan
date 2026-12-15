import { describe, expect, test } from "vitest";
import { mathText, parseMath } from "./math.js";
import { parseFlowchart } from "./mermaid.js";
import { parseSequence } from "./mermaid-sequence.js";
import { parseBlocks, parseInline } from "./markdown.js";

describe("math subset (C09)", () => {
  test("fractions, roots, scripts and Greek letters parse to a tree", () => {
    expect(mathText(parseMath("\\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}"))).toBe(
      "(-b±√(b^2-4ac))/(2a)",
    );
    expect(mathText(parseMath("x_i^2 + \\alpha \\leq \\infty"))).toBe("x_i^2+α≤∞");
    expect(mathText(parseMath("\\sum_{i=1}^{n} i"))).toBe("∑_i=1^n i".replace(" ", ""));
  });

  test("unknown commands stay visible instead of guessing a glyph", () => {
    expect(mathText(parseMath("\\mathbb{R}"))).toBe("R");
    expect(mathText(parseMath("\\frobnicate{x}"))).toContain("\\frobnicate");
  });

  test("pathological nesting and length terminate", () => {
    const deep = "{".repeat(500) + "x" + "}".repeat(500);
    expect(() => parseMath(deep)).not.toThrow();
    expect(() => parseMath("x+".repeat(10_000))).not.toThrow();
  });

  test("display math blocks: $$ and bracket forms, multi-line and unclosed", () => {
    expect(parseBlocks("before\n$$x^2$$\nafter")).toEqual([
      { kind: "para", text: "before" },
      { kind: "math", text: "x^2" },
      { kind: "para", text: "after" },
    ]);
    expect(parseBlocks("$$\na+b\n$$")).toEqual([{ kind: "math", text: "a+b" }]);
    expect(parseBlocks("\\[a+b\\]")).toEqual([{ kind: "math", text: "a+b" }]);
    expect(parseBlocks("$$x^2")).toEqual([{ kind: "math", text: "x^2" }]);
  });

  test("inline math is math; two prices are money", () => {
    expect(parseInline("area $\\pi r^2$ exactly")).toContainEqual({
      kind: "math",
      text: "\\pi r^2",
    });
    expect(parseInline("it costs $5 and $10 total")).toEqual([
      { kind: "text", text: "it costs $5 and $10 total" },
    ]);
    expect(parseInline("a \\(x_i\\) b")).toContainEqual({ kind: "math", text: "x_i" });
    // Code spans win over math, as they win over bold.
    expect(parseInline("`$x$`")).toEqual([{ kind: "code", text: "$x$" }]);
  });
});

describe("mermaid flowchart subset (C10)", () => {
  test("flowchart TD with shapes, labels, chains and dashed edges", () => {
    const chart = parseFlowchart(
      [
        "flowchart TD",
        "  A[Start] --> B{Ready?}",
        "  B -->|yes| C(Done)",
        "  B -.-> D[Wait]",
        "  C --> E((End))",
      ].join("\n"),
    );
    expect(chart).not.toBeNull();
    expect(chart?.direction).toBe("down");
    expect(chart?.nodes.map((node) => [node.id, node.label, node.shape, node.layer])).toEqual([
      ["A", "Start", "box", 0],
      ["B", "Ready?", "diamond", 1],
      ["C", "Done", "round", 2],
      ["D", "Wait", "box", 2],
      ["E", "End", "circle", 3],
    ]);
    expect(chart?.edges).toContainEqual({
      from: "B",
      to: "C",
      label: "yes",
      dashed: false,
      arrow: true,
    });
    expect(chart?.edges.find((edge) => edge.to === "D")?.dashed).toBe(true);
  });

  test("graph LR, bare ids, quoted labels and a cycle still lay out", () => {
    const chart = parseFlowchart('graph LR\nA["One two"] --> B\nB --> A');
    expect(chart?.direction).toBe("right");
    expect(chart?.nodes[0]?.label).toBe("One two");
    expect(chart?.layers).toBeGreaterThanOrEqual(1);
  });

  test("unsupported kinds and directives refuse whole, never half-draw", () => {
    expect(parseFlowchart("sequenceDiagram\nA->>B: hi")).toBeNull();
    expect(parseSequence("sequenceDiagram\nalt ok\nA->>B: hi\nend")).toBeNull();
    expect(parseSequence("flowchart TD\nA --> B")).toBeNull();
    expect(parseFlowchart("flowchart TD\nsubgraph one\nA --> B\nend")).toBeNull();
    expect(parseFlowchart("flowchart TD\nA --> B\nstyle A fill:#f00")).toBeNull();
    expect(parseFlowchart("not a diagram")).toBeNull();
    expect(parseFlowchart("flowchart TD")).toBeNull();
  });

  test("oversized diagrams refuse instead of drawing a wall", () => {
    const lines = ["flowchart TD"];
    for (let i = 0; i < 80; i++) lines.push(`N${String(i)} --> N${String(i + 1)}`);
    expect(parseFlowchart(lines.join("\n"))).toBeNull();
  });
});

describe("sequence subset (C10)", () => {
  test("participants, dashed replies, self-messages and notes parse in order", () => {
    const diagram = parseSequence(
      [
        "sequenceDiagram",
        "participant U as User",
        "U->>App: open",
        "App->>App: think",
        "App-->>U: shown",
        "Note over U: waiting",
      ].join("\n"),
    );
    expect(diagram?.actors).toEqual([
      { id: "U", label: "User" },
      { id: "App", label: "App" },
    ]);
    expect(diagram?.steps.map((step) => [step.kind, step.label, step.dashed])).toEqual([
      ["message", "open", false],
      ["message", "think", false],
      ["message", "shown", true],
      ["note", "waiting", false],
    ]);
  });
});
