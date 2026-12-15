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
    const html = render("```mermaid\nclassDiagram\nA <|-- B\n```");
    expect(html).not.toContain("<svg");
    expect(html).toContain("not drawn yet");
    expect(html).toContain("classDiagram");
  });
});
