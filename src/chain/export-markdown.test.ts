import assert from "node:assert/strict";
import { test } from "node:test";
import type { Event } from "../protocol/types.js";

import { attachmentExtension, linkify, sessionAttachments, sessionMarkdown } from "./export-markdown.js";

function event(seq: number, type: Event["type"], data: unknown): Event {
  return { v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "n", ts: seq, type, data };
}

const events: Event[] = [
  event(1, "session", { id: "s1", title: "Question about ports" }),
  event(2, "message", { text: "what is 7412?", session: "s1" }),
  event(3, "assistant", { text: "the peer port.", session: "s1" }),
  event(4, "session_title", { session: "s1", title: "Port question" }),
];

test("the export carries the renamed title and both voices", () => {
  const markdown = sessionMarkdown(events, "s1");
  assert.ok(markdown.startsWith("# Port question"));
  assert.ok(markdown.includes("## Owner"));
  assert.ok(markdown.includes("what is 7412?"));
  assert.ok(markdown.includes("## Roan"));
  assert.ok(markdown.includes("the peer port."));
  assert.ok(markdown.endsWith("*1 messages — exported from the chain.*"));
});

test("an unknown session exports its id as the title, without lying about content", () => {
  const markdown = sessionMarkdown(events, "zz");
  assert.ok(markdown.startsWith("# Conversation"));
  assert.ok(!markdown.includes("what is 7412?"));
});

const photoEvents: Event[] = [
  event(1, "session", { id: "s1", title: "With photo" }),
  event(2, "message", {
    text: "look at this photo",
    session: "s1",
    image: { mime: "image/jpeg", data: "aGVsbG8" },
  }),
  event(3, "assistant", { text: "Found via the search tool. Source: https://en.wikipedia.org/wiki/Hanseatic_League — more is in the source.", session: "s1" }),
];

test("a photo becomes an attachment reference and the url a real link", () => {
  const markdown = sessionMarkdown(photoEvents, "s1");
  assert.ok(markdown.includes("![photo](attachments/e2.jpg)"));
  assert.ok(markdown.includes("[https://en.wikipedia.org/wiki/Hanseatic_League](https://en.wikipedia.org/wiki/Hanseatic_League)"));
  assert.ok(!markdown.includes("Source: https://en.wikipedia.org/wiki/Hanseatic_League —"));
});

test("sessionAttachments lists the photos ready to write", () => {
  const files = sessionAttachments(photoEvents, "s1");
  assert.deepEqual(files, [{ file: "e2.jpg", mime: "image/jpeg", data: "aGVsbG8" }]);
  assert.deepEqual(sessionAttachments(events, "s1"), []);
});

test("the header names the start, the model and the number of turns", () => {
  const named: Event[] = [
    event(1, "session", { id: "s1", title: "Port question", model: "stub-model" }),
    event(2, "message", { text: "what is 7412?", session: "s1" }),
    event(3, "assistant", { text: "the peer port.", session: "s1" }),
  ];
  const markdown = sessionMarkdown(named, "s1");
  assert.ok(markdown.startsWith("# Port question\n\n*Started 1970-01-01 00:00 UTC · 1 turn · model stub-model*\n\n"));
  assert.ok(markdown.includes("## Owner"));
  assert.ok(markdown.includes("the peer port."));
});

test("a header without a date or a model says only what it knows", () => {
  const unknown = sessionMarkdown(events, "zz");
  assert.ok(unknown.startsWith("# Conversation\n\n*0 turns*\n\n"));
  assert.ok(!unknown.includes(" · model "));
  // The recorded conversation has a start even though no model was recorded.
  const plain = sessionMarkdown(events, "s1");
  assert.ok(plain.includes("Started 1970-01-01 00:00 UTC · 1 turn*"));
  assert.ok(!plain.includes(" · model "));
});

test("linkify leaves wired links alone and extension mapping is honest", () => {
  assert.equal(linkify("see [something](https://example.com) here"), "see [something](https://example.com) here");
  assert.equal(linkify("source https://a.b/c and http://d.e"), "source [https://a.b/c](https://a.b/c) and [http://d.e](http://d.e)");
  assert.equal(attachmentExtension("image/jpeg"), "jpg");
  assert.equal(attachmentExtension("IMAGE/WEBP"), "webp");
  assert.equal(attachmentExtension("rar"), "png");
});

test("several photos and a text attachment export whole", () => {
  const attached: Event[] = [
    event(1, "session", { id: "s1", title: "Files" }),
    event(2, "message", {
      text: "compare these and read the log",
      session: "s1",
      images: [
        { mime: "image/jpeg", data: "QUFB" },
        { mime: "image/png", data: "QkJC" },
      ],
      attachments: [{ name: "server.log", content: "disk full at 03:12" }],
    }),
  ];
  const markdown = sessionMarkdown(attached, "s1");
  assert.ok(markdown.includes("![photo](attachments/e2.jpg)"));
  assert.ok(markdown.includes("![photo](attachments/e2-2.png)"));
  assert.ok(markdown.includes("[Attached file: server.log]"));
  assert.ok(markdown.includes("disk full at 03:12"));
  assert.deepEqual(sessionAttachments(attached, "s1"), [
    { file: "e2.jpg", mime: "image/jpeg", data: "QUFB" },
    { file: "e2-2.png", mime: "image/png", data: "QkJC" },
  ]);
});
