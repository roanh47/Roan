import { describe, expect, it } from "vitest";

import { artifactDocument, artifactKind } from "./artifact.js";

describe("artifactKind", () => {
  it("previews html and svg blocks, nothing else", () => {
    expect(artifactKind("html")).toBe("html");
    expect(artifactKind(" HTML ")).toBe("html");
    expect(artifactKind("svg")).toBe("svg");
    expect(artifactKind("ts")).toBeNull();
    expect(artifactKind("")).toBeNull();
  });
});

describe("artifactDocument", () => {
  it("wraps a fragment, passes a full document through, centres svg", () => {
    expect(artifactDocument("html", "<h1>Hi</h1>")).toContain("<body><h1>Hi</h1></body>");
    const full = "<!doctype html><html><body>x</body></html>";
    expect(artifactDocument("html", full)).toBe(full);
    expect(artifactDocument("svg", "<svg></svg>")).toContain("place-items:center");
    expect(artifactDocument("svg", "<svg></svg>")).toContain("<svg></svg>");
  });
});
