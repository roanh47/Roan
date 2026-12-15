import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { describe, it } from "node:test";

import { MAX_PDF_TEXT_CHARS, extractPdfText } from "./pdf-text.js";
import { MAX_NOTEBOOK_CHARS, renderNotebook } from "./notebook.js";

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

describe("extractPdfText edge cases", () => {
  it("empty, truncated and header-junk inputs degrade to the text there is", async () => {
    assert.equal(await extractPdfText(new Uint8Array(0)), "");
    assert.equal(await extractPdfText(new TextEncoder().encode("%PDF-")), "");
    const junked = Buffer.concat([Buffer.from("gateway junk\n"), Buffer.from(pdf("BT (hi) Tj ET", false))]);
    assert.equal(await extractPdfText(new Uint8Array(junked)), "hi");
    // No endstream, no EOF: the truncated final stream still reads.
    const truncated = Buffer.from("%PDF-1.7\n1 0 obj\n<< >>\nstream\nBT (partial) Tj ET", "latin1");
    assert.equal(await extractPdfText(new Uint8Array(truncated)), "partial");
    // Unterminated literal and hex strings show what arrived.
    assert.equal(await extractPdfText(pdf("BT (open ended Tj", false)), "open ended Tj");
    assert.equal(await extractPdfText(pdf("BT <48656C6C6F", false)), "Hello");
  });

  it("a huge literal string does not overflow the stack", async () => {
    const text = await extractPdfText(pdf(`BT (${"a".repeat(200_000)}) Tj ET`, false));
    assert.equal(text.length, MAX_PDF_TEXT_CHARS);
  });

  it("shown text containing the word endstream is not truncated", async () => {
    assert.equal(
      await extractPdfText(pdf("BT (see endstream here) Tj ET", false)),
      "see endstream here",
    );
  });

  it("an earlier object's filter does not bleed into a plain stream", async () => {
    const flated = pdf("BT (first) Tj ET", true);
    const plain = pdf("BT (second) Tj ET", false);
    const both = Buffer.concat([Buffer.from(flated), Buffer.from(plain).subarray(9)]);
    assert.equal(await extractPdfText(new Uint8Array(both)), "first\n\nsecond");
  });

  it("metadata and object streams are not mistaken for page text", async () => {
    const meta = Buffer.from(
      "%PDF-1.7\n1 0 obj\n<< /Type /Metadata /Subtype /XML /Length 30 >>\nstream\n<x>(not page text) Tj</x>    \nendstream\nendobj\n",
      "latin1",
    );
    const page = Buffer.from(pdf("BT (real) Tj ET", false)).subarray(9);
    assert.equal(await extractPdfText(new Uint8Array(Buffer.concat([meta, page]))), "real");
  });

  it("TJ kerning gaps become spaces; WinAnsi and UTF-16LE decode", async () => {
    assert.equal(
      await extractPdfText(pdf("BT [(Hel) 20 (lo) -400 (world)] TJ ET", false)),
      "Hello world",
    );
    const winAnsi = pdf("BT (\x93hi\x94 \x80) Tj ET", false);
    assert.equal(await extractPdfText(winAnsi), "\u201chi\u201d \u20ac");
    assert.equal(await extractPdfText(pdf("BT <FFFE48006900> Tj ET", false)), "Hi");
  });

  it("an encrypted trailer at the end of a large file still refuses", async () => {
    const body = pdf(`BT (${"x".repeat(80_000)}) Tj ET`, false);
    const marked = Buffer.concat([Buffer.from(body), Buffer.from("trailer << /Encrypt 5 0 R >>\n%%EOF")]);
    assert.equal(await extractPdfText(new Uint8Array(marked)), "");
  });

  it("a decompression bomb is bounded, not expanded whole", async () => {
    // ~6 MB of shown text in one small flate stream.
    const bomb = pdf(`BT (${"y".repeat(6_000_000)}) Tj ET`, true);
    const text = await extractPdfText(bomb);
    assert.ok(text.length <= MAX_PDF_TEXT_CHARS);
  });
});

describe("renderNotebook edge cases", () => {
  it("rich HTML/script outputs never ride along; plain text stays fenced", () => {
    const rendered =
      renderNotebook(
        JSON.stringify({
          cells: [
            {
              cell_type: "code",
              source: "x = 1\n```\n<script>alert(1)</script>",
              outputs: [
                {
                  output_type: "display_data",
                  data: {
                    "text/html": "<script>alert(2)</script>",
                    "image/svg+xml": "<svg onload=alert(3)>",
                    "application/javascript": "alert(4)",
                    "text/plain": "ok",
                  },
                },
              ],
            },
          ],
        }),
      ) ?? "";
    assert.ok(!rendered.includes("alert(2)"));
    assert.ok(!rendered.includes("alert(3)"));
    assert.ok(!rendered.includes("alert(4)"));
    // The cell's own script text is inside a fence longer than its ``` run.
    assert.match(rendered, /````python\n# cell 1\nx = 1\n```\n<script>alert\(1\)<\/script>\n````/);
    assert.match(rendered, /Output:\n```\nok\n```/);
  });

  it("BOM, nbformat 3, kernel language and ANSI tracebacks", () => {
    assert.equal(renderNotebook("\ufeff" + JSON.stringify({ cells: [] })), "(empty notebook)");
    const v3 = JSON.stringify({
      worksheets: [{ cells: [{ cell_type: "code", input: "print(1)", prompt_number: 2, outputs: [] }] }],
      metadata: { language_info: { name: "R" } },
    });
    assert.match(renderNotebook(v3) ?? "", /```r\n# cell 1 \[2\]\nprint\(1\)/);
    const err = JSON.stringify({
      cells: [
        {
          cell_type: "code",
          source: "boom()",
          outputs: [
            {
              output_type: "error",
              ename: "ValueError",
              evalue: "x",
              traceback: ["\u001b[31mValueError\u001b[0m: x\u202e"],
            },
          ],
        },
      ],
    });
    const rendered = renderNotebook(err) ?? "";
    assert.ok(!rendered.includes("\u001b"));
    assert.ok(!rendered.includes("\u202e"));
    assert.match(rendered, /ValueError: x/);
  });

  it("malformed shapes and empty notebooks", () => {
    assert.equal(renderNotebook(""), null);
    assert.equal(renderNotebook("[]"), null);
    assert.equal(renderNotebook('{"cells":[null,42,{"cell_type":"markdown","source":""}]}'), "(empty notebook)");
    assert.equal(
      renderNotebook('{"cells":[{"cell_type":"code","source":42,"outputs":"nope","execution_count":-1.5}]}'),
      "```python\n# cell 1\n\n```",
    );
  });

  it("huge notebooks are capped with a marker, not rendered whole", () => {
    const many = JSON.stringify({
      cells: Array.from({ length: 5_000 }, () => ({ cell_type: "markdown", source: "x".repeat(200) })),
    });
    const rendered = renderNotebook(many) ?? "";
    assert.ok(rendered.length <= MAX_NOTEBOOK_CHARS + 100);
    assert.match(rendered, /Notebook truncated/);
    const oneBig = JSON.stringify({
      cells: [{ cell_type: "code", source: "y".repeat(500_000), outputs: [{ output_type: "stream", text: "z".repeat(500_000) }] }],
    });
    assert.ok((renderNotebook(oneBig) ?? "").length < 100_000);
  });
});
