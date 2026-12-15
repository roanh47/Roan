import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { describe, it } from "node:test";

import { extractPdfText } from "./pdf-text.js";
import { renderNotebook } from "./notebook.js";

/** A minimal one-page PDF around one content stream, plain or flated. */
function pdf(content: string, flate: boolean): Uint8Array {
  const stream = flate ? deflateSync(Buffer.from(content, "latin1")) : Buffer.from(content, "latin1");
  const head = Buffer.from(
    `%PDF-1.7\n1 0 obj\n<< /Length ${String(stream.length)}${flate ? " /Filter /FlateDecode" : ""} >>\nstream\n`,
    "latin1",
  );
  const tail = Buffer.from("\nendstream\nendobj\n%%EOF\n", "latin1");
  return new Uint8Array(Buffer.concat([head, stream, tail]));
}

describe("extractPdfText", () => {
  it("reads shown text from a plain content stream, line moves included", async () => {
    const bytes = pdf("BT /F1 12 Tf (Hello Roan) Tj 0 -14 Td (second line) Tj ET", false);
    assert.equal(await extractPdfText(bytes), "Hello Roan\nsecond line");
  });

  it("inflates a FlateDecode stream and joins TJ fragments", async () => {
    const bytes = pdf("BT [(Hel) 20 (lo) -30 ( world)] TJ ET", true);
    assert.equal(await extractPdfText(bytes), "Hello world");
  });

  it("resolves escapes, octal and nested parentheses", async () => {
    const bytes = pdf(String.raw`BT (a \(b\) \050c\051\nnext) Tj ET`, false);
    assert.equal(await extractPdfText(bytes), "a (b) (c)\nnext");
  });

  it("decodes hex strings, UTF-16BE included", async () => {
    const bytes = pdf("BT <48656C6C6F> Tj <FEFF0057006F0072006C0064> Tj ET", false);
    assert.equal(await extractPdfText(bytes), "HelloWorld");
  });

  it("returns empty for non-PDFs, encrypted PDFs and textless pages", async () => {
    assert.equal(await extractPdfText(new TextEncoder().encode("not a pdf")), "");
    const encrypted = pdf("BT (secret) Tj ET", false);
    const marked = new Uint8Array(Buffer.concat([Buffer.from("%PDF-1.7 /Encrypt 5 0 R\n"), encrypted.subarray(9)]));
    assert.equal(await extractPdfText(marked), "");
    assert.equal(await extractPdfText(pdf("0 0 612 792 re f", false)), "");
  });
});

describe("renderNotebook", () => {
  it("renders markdown, code cells and their plain outputs in order", () => {
    const source = JSON.stringify({
      cells: [
        { cell_type: "markdown", source: ["# Title\n", "words"] },
        {
          cell_type: "code",
          execution_count: 3,
          source: "print(1)",
          outputs: [{ output_type: "stream", text: ["1\n"] }],
        },
        { cell_type: "code", source: ["raise ValueError('x')"], outputs: [{ output_type: "error", ename: "ValueError", evalue: "x" }] },
      ],
      metadata: {},
      nbformat: 4,
    });
    const rendered = renderNotebook(source) ?? "";
    assert.match(rendered, /# Title\nwords/);
    assert.match(rendered, /# cell 2 \[3\]\nprint\(1\)/);
    assert.match(rendered, /Output:\n```\n1\n```/);
    assert.match(rendered, /ValueError: x/);
  });

  it("returns null for anything that is not a notebook", () => {
    assert.equal(renderNotebook("not json"), null);
    assert.equal(renderNotebook('{"cells": "nope"}'), null);
    assert.equal(renderNotebook('{"cells": []}'), "(empty notebook)");
  });
});
