import { describe, expect, it } from "vitest";

import { MAX_ARTIFACT_CHARS, artifactDocument, artifactKind, artifactPreviewable } from "./artifact.js";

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
    const full = "<!doctype html><html><head><title>t</title></head><body>x</body></html>";
    const drawn = artifactDocument("html", full);
    expect(drawn).toContain("<body>x</body>");
    // The policy lands first in the head, before anything the document loads.
    expect(drawn.indexOf("Content-Security-Policy")).toBeLessThan(drawn.indexOf("<title>"));
    expect(artifactDocument("svg", "<svg></svg>")).toContain("place-items:center");
    expect(artifactDocument("svg", "<svg></svg>")).toContain("<svg></svg>");
  });
});

describe("artifact edge cases", () => {
  it("language tags with attributes or dots still classify", () => {
    expect(artifactKind('html title="demo"')).toBe("html");
    expect(artifactKind(".svg")).toBe("svg");
    expect(artifactKind("xhtml")).toBe("html");
    expect(artifactKind("htmlx")).toBeNull();
  });

  it("empty, oversized and svg-less blocks offer no preview", () => {
    expect(artifactPreviewable("html", "   \n ")).toBe(false);
    expect(artifactPreviewable("html", "x".repeat(MAX_ARTIFACT_CHARS + 1))).toBe(false);
    expect(artifactPreviewable("html", "x".repeat(MAX_ARTIFACT_CHARS))).toBe(true);
    expect(artifactPreviewable("svg", "<p>not a picture</p>")).toBe(false);
    expect(artifactPreviewable("svg", "<svg viewBox='0 0 1 1'></svg>")).toBe(true);
  });

  it("the preview document is inline-only: no network, no forms, no frames", () => {
    const doc = artifactDocument(
      "html",
      '<script src="https://example.invalid/x.js"></script><img src="https://example.invalid/p.gif">',
    );
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain("connect-src 'none'");
    expect(doc).toContain("form-action 'none'");
    expect(doc).toContain("frame-src 'none'");
    expect(doc).toContain("script-src 'unsafe-inline'");
    // The hostile markup is still there, but the policy above it is what
    // the frame enforces; nothing in the block can widen it.
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("example.invalid"));
  });

  it("an SVG preview forbids script outright, handlers included", () => {
    const doc = artifactDocument("svg", '<svg onload="alert(1)"><script>alert(2)</script></svg>');
    expect(doc).toContain("script-src 'none'");
  });

  it("oversized documents become a plain refusal, content dropped", () => {
    const doc = artifactDocument("html", `<script>${"x".repeat(MAX_ARTIFACT_CHARS)}</script>`);
    expect(doc).toContain("too large to draw");
    expect(doc.length).toBeLessThan(1000);
  });

  it("a document behind a BOM and comments is still a document", () => {
    const doc = artifactDocument("html", "\ufeff<!-- hi --><html><body>x</body></html>");
    expect(doc).toContain("Content-Security-Policy");
    expect(doc).toContain("<body>x</body>");
    expect(doc).not.toContain("font-family:system-ui");
  });
});

