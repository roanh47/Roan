import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Markdown } from "./Markdown.js";

function render(source: string): string {
  return renderToStaticMarkup(createElement(Markdown, { source }));
}

describe("Markdown math and diagrams (C09/C10)", () => {
  test("display and inline math render as math, with the source as title", () => {
    const html = render("Euler: $e^{i\\pi} + 1 = 0$\n\n$$\\frac{a}{b}$$");
    expect(html).toContain('role="math"');
    expect(html).toContain("md__frac");
    expect(html).toContain("π");
    expect(html).not.toContain("$$");
  });

  test("model markup inside math stays escaped text", () => {
    const html = render("$$<script>alert(1)</script>$$");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  test("a mermaid flowchart renders as labelled SVG", () => {
    const html = render("```mermaid\nflowchart TD\nA[Start] --> B[Done]\n```");
    expect(html).toContain("<svg");
    expect(html).toContain("Start");
    expect(html).toContain('aria-label="Diagram: Start, Done"');
  });

  test("a mermaid sequence diagram renders actors, arrows and notes as SVG", () => {
    const html = render(
      "```mermaid\nsequenceDiagram\nparticipant U as User\nU->>App: open\nApp-->>U: shown\nNote over U,App: fast\n```",
    );
    expect(html).toContain("<svg");
    expect(html).toContain('aria-label="Sequence diagram: User, App"');
    expect(html).toContain("open");
    expect(html).toContain("fast");
  });

  test("an unsupported diagram kind shows its source, labelled", () => {
    const html = render("```mermaid\npie title Pets\n\"Dogs\" : 3\n```");
    expect(html).not.toContain("<svg");
    expect(html).toContain("not drawn yet");
    expect(html).toContain("pie title Pets");
  });

  test("state and class diagrams render as labelled SVG", () => {
    const state = render("```mermaid\nstateDiagram-v2\n[*] --> Idle\nIdle --> [*]\n```");
    expect(state).toContain("<svg");
    expect(state).toContain("Idle");
    const klass = render("```mermaid\nclassDiagram\nAnimal <|-- Dog\n```");
    expect(klass).toContain("<svg");
    expect(klass).toContain('aria-label="Diagram: Animal, Dog"');
  });

  test("hostile labels render as escaped text, never markup", () => {
    const html = render("```mermaid\nflowchart TD\nA[<img src=x onerror=alert(1)>] --> B\n```");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("onerror");
  });
});
