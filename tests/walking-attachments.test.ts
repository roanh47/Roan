/**
 * Walking tests for message attachments: the append frame the composer
 * sends, through the control socket and turn execution, to the exact
 * request body the stub model receives — and into the chain, so the next
 * turn (and every other device) replays the same file.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { lastText, startWalkingDaemon } from "./walking-harness.js";

const DISTIL = { chunks: [{ content: "[]" }] };
const answer = (text: string) => ({ chunks: [{ content: text }] });

/** Every message text in a recorded provider request, flattened. */
function requestText(body: unknown): string {
  return JSON.stringify(body);
}

test("a text attachment reaches the provider request and the chain", async () => {
  const daemon = await startWalkingDaemon([answer("The log says the disk filled."), DISTIL]);
  try {
    daemon.send({
      t: "append",
      event: {
        id: randomUUID(),
        type: "message",
        data: {
          text: "what went wrong here?",
          attachments: [
            { name: "server.log", content: "ERROR disk full on /dev/sda1 at 03:12" },
            { name: "notes.md", content: "# Notes\nthe backup ran late" },
          ],
        },
      },
    });
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "The log says the disk filled.");

    const sent = requestText(daemon.stub.requests[0]?.body);
    assert.ok(sent.includes("what went wrong here?"), "the owner's words are in the request");
    assert.ok(sent.includes("[Attached file: server.log]"), "the file is named in the request");
    assert.ok(sent.includes("ERROR disk full on /dev/sda1"), "the file content is in the request");
    assert.ok(sent.includes("the backup ran late"), "the second file is in the request too");

    const stored = daemon.events().find((event) => event.type === "message");
    const data = stored?.data as { attachments?: { name: string; content: string }[] } | undefined;
    assert.equal(data?.attachments?.length, 2, "both files are stored on the chain event");
    assert.equal(data?.attachments?.[0]?.name, "server.log");
  } finally {
    await daemon.close();
  }
});

test("the next turn still sees the attachment through history replay", async () => {
  const daemon = await startWalkingDaemon([
    answer("Noted."),
    DISTIL,
    answer("It was the disk."),
    DISTIL,
  ]);
  try {
    daemon.send({
      t: "append",
      event: {
        id: randomUUID(),
        type: "message",
        data: {
          text: "remember this log",
          attachments: [{ name: "a.log", content: "unique-marker-4711 happened" }],
        },
      },
    });
    await daemon.waitIdle();
    daemon.say("what happened in that log?");
    await daemon.waitIdle();
    const secondTurn = daemon.stub.requests
      .map((request) => requestText(request.body))
      .filter((body) => body.includes("what happened in that log?"));
    assert.ok(secondTurn.length > 0, "the second turn reached the model");
    assert.ok(
      secondTurn.some((body) => body.includes("unique-marker-4711")),
      "the attachment content rides the replayed history",
    );
  } finally {
    await daemon.close();
  }
});

test("legacy single image and multi-photo frames both reach the request", async () => {
  const daemon = await startWalkingDaemon([
    answer("One photo."),
    DISTIL,
    answer("Two photos."),
    DISTIL,
  ]);
  try {
    daemon.send({
      t: "append",
      event: {
        id: randomUUID(),
        type: "message",
        data: { text: "[image]", image: { mime: "image/jpeg", data: "QUFB" } },
      },
    });
    await daemon.waitIdle();
    assert.ok(
      requestText(daemon.stub.requests[0]?.body).includes("data:image/jpeg;base64,QUFB"),
      "the legacy single image is in the request",
    );
    const first = daemon.events().find((event) => event.type === "message");
    assert.deepEqual(
      (first?.data as { image?: unknown } | undefined)?.image,
      { mime: "image/jpeg", data: "QUFB" },
      "one photo is stored in the legacy field",
    );

    daemon.send({
      t: "append",
      event: {
        id: randomUUID(),
        type: "message",
        data: {
          text: "compare these",
          images: [
            { mime: "image/jpeg", data: "QkJC" },
            { mime: "image/jpeg", data: "Q0ND" },
          ],
        },
      },
    });
    await daemon.waitIdle();
    const bodies = daemon.stub.requests.map((request) => requestText(request.body));
    assert.ok(
      bodies.some((body) => body.includes("base64,QkJC") && body.includes("base64,Q0ND")),
      "both photos are in one request",
    );
  } finally {
    await daemon.close();
  }
});

test("oversized and malformed attachments are capped, the words still land", async () => {
  const daemon = await startWalkingDaemon([answer("Capped but answered."), DISTIL]);
  try {
    daemon.send({
      t: "append",
      event: {
        id: randomUUID(),
        type: "message",
        data: {
          text: "here is a huge log",
          attachments: [
            { name: "huge.log", content: "y".repeat(200_000) },
            { name: 42, content: "not a name" },
            "junk",
          ],
        },
      },
    });
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Capped but answered.");
    const stored = daemon.events().find((event) => event.type === "message");
    const data = stored?.data as { attachments?: { content: string }[] } | undefined;
    assert.equal(data?.attachments?.length, 1, "only the well-formed file is stored");
    assert.ok(
      (data?.attachments?.[0]?.content.length ?? 0) <= 64_000,
      "its content is capped per file",
    );
  } finally {
    await daemon.close();
  }
});

test("retrying a failed turn re-asks the message with its attachment", async () => {
  const daemon = await startWalkingDaemon([
    { error: { status: 400, body: '{"error":{"message":"provider is down"}}' } },
    DISTIL,
    answer("Retried and answered."),
    DISTIL,
  ]);
  try {
    daemon.send({
      t: "append",
      event: {
        id: randomUUID(),
        type: "message",
        data: {
          text: "read this log",
          attachments: [{ name: "a.log", content: "retry-marker-99 in the log" }],
        },
      },
    });
    const failure = await daemon.waitEvent((event) => event.type === "error", "the failed turn");
    await daemon.waitIdle();
    const reply = await daemon.request<{ ok?: boolean }>("regenerate", {
      seq: failure.seq,
      label: "retry",
    });
    assert.equal(reply.ok, true);
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Retried and answered.");
    const checkpoint = daemon.events().find((event) => event.type === "checkpoint");
    assert.equal(
      (checkpoint?.data as { label?: unknown } | undefined)?.label,
      "retry",
      "the chain names it a retry, not a regenerate",
    );
    const bodies = daemon.stub.requests.map((request) => requestText(request.body));
    assert.ok(
      bodies.filter((body) => body.includes("retry-marker-99")).length >= 2,
      "the attachment rode both the failed turn and the retry",
    );
  } finally {
    await daemon.close();
  }
});
