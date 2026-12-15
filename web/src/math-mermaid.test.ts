import { describe, expect, test } from "vitest";
import { mathText, parseMath } from "./math.js";
import { parseFlowchart } from "./mermaid.js";
import { parseSequence } from "./mermaid-sequence.js";
import { parseClassDiagram, parseDiagram, parseStateDiagram } from "./mermaid-state-class.js";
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
    expect(parseSequence("flowchart TD\nA --> B")).toBeNull();
    expect(parseFlowchart("flowchart TD\nsubgraph one\nA --> B\nend")).toBeNull();
    expect(parseFlowchart('flowchart TD\nA --> B\nclick A "https://example.invalid"')).toBeNull();
    // Styling is cosmetic: ignored, structure still drawn.
    expect(parseFlowchart("flowchart TD\nclassDef hot fill:#f00\nA:::hot --> B\nstyle B fill:#0f0\nclass A hot")).not.toBeNull();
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

describe("mermaid flowchart expansion (C10)", () => {
  test("bare header, frontmatter, init directive, semicolons and inline comments", () => {
    const chart = parseFlowchart(
      "---\ntitle: Flow\n---\n%%{init: {'theme': 'dark'}}%%\nflowchart\nA --> B; B --> C %% done",
    );
    expect(chart?.nodes.map((node) => node.id)).toEqual(["A", "B", "C"]);
    expect(chart?.direction).toBe("down");
  });

  test("the full common shape set parses with its shapes", () => {
    const chart = parseFlowchart(
      [
        "flowchart LR",
        "A([Start]) --> B[[Sub]] --> C[(DB)] --> D{{Hex}}",
        "D --> E[/Para/] --> F[/Trap\\] --> G>Flag] --> H(((End)))",
      ].join("\n"),
    );
    expect(chart?.nodes.map((node) => node.shape)).toEqual([
      "stadium", "subroutine", "cylinder", "hexagon",
      "parallelogram", "trapezoid", "asymmetric", "circle",
    ]);
  });

  test("text-label edges, bidirectional, plain and group edges", () => {
    const chart = parseFlowchart(
      ["flowchart TD", "A -- yes --> B", "B <--> C", "D & E --> F", "F --- G", "G -. maybe .-> H"].join("\n"),
    );
    expect(chart?.edges).toContainEqual(
      expect.objectContaining({ from: "A", to: "B", label: "yes" }),
    );
    expect(chart?.edges.find((edge) => edge.from === "B")?.both).toBe(true);
    expect(chart?.edges.filter((edge) => edge.to === "F")).toHaveLength(2);
    expect(chart?.edges.find((edge) => edge.to === "G")?.arrow).toBe(false);
    expect(chart?.edges.find((edge) => edge.to === "H")).toEqual(
      expect.objectContaining({ label: "maybe", dashed: true }),
    );
  });

  test("quoted labels keep delimiters; markup and entities become words", () => {
    const chart = parseFlowchart(
      'flowchart TD\nA["foo [bar] (baz)"] --> B[<b>Bold</b> &amp; <i>calm</i>]\nB -->|a #35; b| C',
    );
    expect(chart?.nodes[0]?.label).toBe("foo [bar] (baz)");
    expect(chart?.nodes[1]?.label).toBe("Bold & calm");
    expect(chart?.edges[1]?.label).toBe("a # b");
  });

  test("hostile and oversized input refuses or stays inert text", () => {
    const chart = parseFlowchart("flowchart TD\nA[<script>alert(1)</script>] --> B");
    expect(chart?.nodes[0]?.label).toBe("alert(1)");
    expect(chart?.nodes[0]?.label).not.toContain("<");
    const huge = parseFlowchart(`flowchart TD\nA[${"x".repeat(5000)}] --> B`);
    expect((huge?.nodes[0]?.label.length ?? 0)).toBeLessThanOrEqual(200);
    expect(parseFlowchart(`flowchart TD\n${"A --> B\n".repeat(20000)}`)).toBeNull();
    expect(parseFlowchart("flowchart TD\nA --> ")).toBeNull();
    expect(parseFlowchart("")).toBeNull();
  });
});

describe("sequence expansion (C10)", () => {
  test("alt/else/end blocks draw as labelled dividers and must balance", () => {
    const diagram = parseSequence(
      ["sequenceDiagram", "alt ok", "A->>B: hi", "else no", "A->>B: bye", "end"].join("\n"),
    );
    expect(diagram?.steps.map((step) => [step.kind, step.label])).toEqual([
      ["block", "alt: ok"],
      ["message", "hi"],
      ["block", "else: no"],
      ["message", "bye"],
      ["block", "end"],
    ]);
    expect(parseSequence("sequenceDiagram\nalt ok\nA->>B: hi")).toBeNull();
    expect(parseSequence("sequenceDiagram\nA->>B: hi\nend")).toBeNull();
    expect(parseSequence("sequenceDiagram\nelse no\nA->>B: hi")).toBeNull();
  });

  test("activation marks, create/destroy and bidirectional arrows", () => {
    const diagram = parseSequence(
      ["sequenceDiagram", "create participant B", "A->>+B: hi", "B-->>-A: yo", "A<<->>B: both", "destroy B"].join("\n"),
    );
    expect(diagram?.actors.map((actor) => actor.id)).toEqual(["B", "A"]);
    expect(diagram?.steps.map((step) => step.label)).toEqual(["hi", "yo", "both"]);
    expect(diagram?.steps[1]?.dashed).toBe(true);
  });
});

describe("state and class diagrams (C10)", () => {
  test("state transitions, start/end, labels and choice", () => {
    const chart = parseStateDiagram(
      [
        "stateDiagram-v2",
        "[*] --> Idle",
        'state "Waiting for work" as Idle',
        "Idle --> Running: start",
        "Running --> Done",
        "Done --> [*]",
      ].join("\n"),
    );
    expect(chart?.nodes.map((node) => node.label)).toContain("Waiting for work");
    expect(chart?.nodes.filter((node) => node.shape === "circle")).toHaveLength(2);
    expect(chart?.edges).toContainEqual(
      expect.objectContaining({ from: "Idle", to: "Running", label: "start" }),
    );
    expect(parseStateDiagram("stateDiagram-v2\nstate Outer {\nInner --> [*]\n}")).toBeNull();
    expect(parseDiagram("stateDiagram-v2\n[*] --> A")).not.toBeNull();
  });

  test("class relations lay out parent-first with labels and cardinalities", () => {
    const chart = parseClassDiagram(
      [
        "classDiagram",
        "class Animal {",
        "  +String name",
        "  +speak()",
        "}",
        "Animal <|-- Dog",
        'Dog "1" --> "*" Toy : owns',
        "class Box~T~",
        "Box~T~ *-- Toy",
      ].join("\n"),
    );
    expect(chart?.nodes.map((node) => node.label)).toContain("Box<T>");
    // Inheritance edge runs child -> parent so the parent layers first.
    expect(chart?.edges).toContainEqual(
      expect.objectContaining({ from: "Dog", to: "Animal" }),
    );
    expect(chart?.edges).toContainEqual(
      expect.objectContaining({ from: "Dog", to: "Toy", label: "owns" }),
    );
    expect(chart?.nodes.find((node) => node.id === "Animal")?.layer).toBeLessThan(
      chart?.nodes.find((node) => node.id === "Dog")?.layer ?? 99,
    );
    expect(parseClassDiagram("classDiagram\nnamespace Shapes {\nclass Circle\n}")).toBeNull();
    expect(parseClassDiagram("classDiagram\nclass Unclosed {")).toBeNull();
  });
});

