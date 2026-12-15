import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_TEXT_ATTACHMENT_CHARS,
  MAX_TEXT_ATTACHMENTS,
  classifyAttachmentFile,
  formatTextAttachment,
  imageEventFields,
  looksBinary,
  normalizeImages,
  normalizeTextAttachments,
  unsupportedAttachmentReason,
  withTextAttachments,
} from "./attachments.js";

describe("classifying an attached file", () => {
  it("reads photos as images and notes, logs, data and code as text", () => {
    assert.equal(classifyAttachmentFile("shot.png", "image/png"), "image");
    assert.equal(classifyAttachmentFile("notes.md", ""), "text");
    assert.equal(classifyAttachmentFile("server.LOG", "text/plain"), "text");
    assert.equal(classifyAttachmentFile("data.csv", "text/csv"), "text");
    assert.equal(classifyAttachmentFile("main.ts", ""), "text");
    assert.equal(classifyAttachmentFile("config.json", "application/json"), "text");
    assert.equal(classifyAttachmentFile("Dockerfile", ""), "text");
    assert.equal(classifyAttachmentFile("mystery", "text/plain"), "text");
  });

  it("classifies PDFs for extraction and refuses binaries by name", () => {
    assert.equal(classifyAttachmentFile("paper.pdf", "application/pdf"), "pdf");
    assert.equal(classifyAttachmentFile("paper.PDF", ""), "pdf");
    assert.equal(classifyAttachmentFile("notebook.ipynb", ""), "text");
    assert.equal(classifyAttachmentFile("archive.zip", "application/zip"), "unsupported");
    assert.equal(classifyAttachmentFile("program.exe", ""), "unsupported");
    assert.match(unsupportedAttachmentReason("paper.pdf", "application/pdf"), /no readable text/);
    assert.match(unsupportedAttachmentReason("archive.zip", ""), /not a photo or a text-like file/);
  });

  it("spots binary content that was read as text", () => {
    assert.equal(looksBinary("plain words\nwith lines\tand tabs"), false);
    assert.equal(looksBinary("PK\u0003\u0004\u0000\u0000binary"), true);
    assert.equal(looksBinary(""), false);
  });
});

describe("normalizing attachments from a frame", () => {
  it("keeps the well-formed ones, cleans names and enforces the caps", () => {
    const many = Array.from({ length: MAX_TEXT_ATTACHMENTS + 3 }, (_, index) => ({
      name: `../dir/file-${String(index)}.txt`,
      content: "x".repeat(MAX_TEXT_ATTACHMENT_CHARS + 10),
    }));
    const kept = normalizeTextAttachments([{ name: 1, content: "no" }, "junk", ...many]);
    assert.equal(kept.length, 3, "the total cap admits three full-size files");
    assert.equal(kept[0]?.name, "file-0.txt");
    assert.equal(kept[0]?.content.length, MAX_TEXT_ATTACHMENT_CHARS);
  });

  it("reads the legacy single image and the multi-photo field", () => {
    const one = { mime: "image/jpeg", data: "AAAA" };
    const two = { mime: "image/jpeg", data: "BBBB" };
    assert.deepEqual(normalizeImages(one, undefined), [one]);
    assert.deepEqual(normalizeImages(undefined, [one, two]), [one, two]);
    assert.deepEqual(normalizeImages({ mime: "image/jpeg", data: "" }, undefined), []);
    assert.deepEqual(normalizeImages(undefined, "junk"), []);
  });

  it("stores one photo in the legacy field and several in the new one", () => {
    const one = { mime: "image/jpeg", data: "AAAA" };
    const two = { mime: "image/jpeg", data: "BBBB" };
    assert.deepEqual(imageEventFields([]), {});
    assert.deepEqual(imageEventFields([one]), { image: one });
    assert.deepEqual(imageEventFields([one, two]), { images: [one, two] });
  });
});

describe("formatting attachments for the model", () => {
  it("names the file and fences it past any backticks inside", () => {
    const formatted = formatTextAttachment({ name: "notes.md", content: "a ``` b" });
    assert.match(formatted, /^\[Attached file: notes\.md\]\n````\na ``` b\n````$/);
  });

  it("puts the attachments after the owner's words", () => {
    const joined = withTextAttachments("read this", [{ name: "a.txt", content: "hello" }]);
    assert.ok(joined.startsWith("read this\n\n[Attached file: a.txt]"));
    assert.ok(joined.includes("hello"));
    assert.equal(withTextAttachments("plain", []), "plain");
  });
});
