import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { RecapCard } from "./RecapCard.js";

describe("RecapCard (C06)", () => {
  test("renders counts, topics, tools and where it left off", () => {
    const html = renderToStaticMarkup(
      createElement(RecapCard, {
        recap: {
          userMessages: 2,
          assistantMessages: 2,
          firstAt: 1_700_000_000_000,
          lastAt: 1_700_000_600_000,
          topics: ["fix the parser"],
          tools: [{ name: "run_shell", count: 3 }],
          failures: 1,
          summary: null,
          lastAnswer: "Done.",
        },
        onClose: () => undefined,
      }),
    );
    expect(html).toContain("Session recap");
    expect(html).toContain("fix the parser");
    expect(html).toContain("run_shell ×3");
    expect(html).toContain("1 failure");
    expect(html).toContain("Where it left off: Done.");
    expect(html).toContain("Close recap");
  });
});
