/**
 * An attached photo, checked where it matters: in the request body each
 * adapter sends (C32/M21), and Google thought parts on the reasoning stream
 * (M11). `fetch` is replaced for the duration of each test; nothing leaves
 * the process and no key is real.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { ChatMessage } from "../types.js";
import { createAdapter } from "./factory.js";
import { parseImageUrl } from "./image-part.js";

const CFG = { baseUrl: "http://127.0.0.1:9/v1", apiKey: "test-key", model: "test-model" };
const PNG = "iVBORw0KGgoAAAANSUhEUg==";
const PHOTO: ChatMessage = {
  role: "user",
  content: [
    { type: "text", text: "what is in this photo?" },
    { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
  ],
};

const realFetch = globalThis.fetch;
let bodies: Record<string, unknown>[] = [];
let stream =
      'data: {"type":"message_stop"}\n\n' +
      'data: {"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}]}\n\n' +
      "data: [DONE]\n\n";

beforeEach(() => {
  bodies = [];
  stream =
      'data: {"type":"message_stop"}\n\n' +
      'data: {"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}]}\n\n' +
      "data: [DONE]\n\n";
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const raw = typeof init?.body === "string" ? init.body : "";
    bodies.push(JSON.parse(raw) as Record<string, unknown>);
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function sentBody(): Record<string, unknown> {
  const body = bodies.at(-1);
  assert.ok(body !== undefined, "the adapter sent no request");
  return body;
}

describe("an attached photo reaches the model request", () => {
  it("OpenAI-compatible: the image_url part rides along as a data URL", async () => {
    stream = 'data: {"choices":[{"delta":{"content":"a cat"}}]}\n\ndata: [DONE]\n\n';
    const answer = await createAdapter("openai", CFG).send([PHOTO]);
    assert.equal(answer.message.content, "a cat");
    assert.deepEqual(sentBody()["messages"], [
      {
        role: "user",
        content: [
          { type: "text", text: "what is in this photo?" },
          { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
        ],
      },
    ]);
  });

  it("Anthropic: the photo becomes a base64 image block, not placeholder text", async () => {
    stream =
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"a cat"}}\n\ndata: {"type":"message_stop"}\n\n';
    const answer = await createAdapter("anthropic", CFG).send([PHOTO]);
    assert.equal(answer.message.content, "a cat");
    assert.deepEqual(sentBody()["messages"], [
      {
        role: "user",
        content: [
          { type: "text", text: "what is in this photo?" },
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: PNG },
            cache_control: { type: "ephemeral" },
          },
        ],
      },
    ]);
    assert.ok(!JSON.stringify(sentBody()).includes("[image]"));
  });

  it("Google: the photo becomes inlineData, not placeholder text", async () => {
    stream =
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"a cat"}]},"finishReason":"STOP"}]}\n\n';
    const answer = await createAdapter("google", CFG).send([PHOTO]);
    assert.equal(answer.message.content, "a cat");
    assert.deepEqual(sentBody()["contents"], [
      {
        role: "user",
        parts: [
          { text: "what is in this photo?" },
          { inlineData: { mimeType: "image/png", data: PNG } },
        ],
      },
    ]);
    assert.ok(!JSON.stringify(sentBody()).includes("[image]"));
  });

  it("a remote photo URL keeps each family's URL spelling", async () => {
    const remote: ChatMessage = {
      role: "user",
      content: [
        { type: "text", text: "look" },
        { type: "image_url", image_url: { url: "https://example.test/cat.png" } },
      ],
    };
    stream =
      'data: {"type":"message_stop"}\n\n' +
      'data: {"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}]}\n\n' +
      "data: [DONE]\n\n";
    await createAdapter("anthropic", CFG).send([remote]);
    assert.deepEqual(sentBody()["messages"], [
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          // The last block carries the prompt-cache breakpoint.
          {
            type: "image",
            source: { type: "url", url: "https://example.test/cat.png" },
            cache_control: { type: "ephemeral" },
          },
        ],
      },
    ]);
    await createAdapter("google", CFG).send([remote]);
    assert.deepEqual(sentBody()["contents"], [
      { role: "user", parts: [{ text: "look" }, { fileData: { fileUri: "https://example.test/cat.png" } }] },
    ]);
  });

  it("an image part no adapter can carry is dropped, the text survives", async () => {
    const broken: ChatMessage = {
      role: "user",
      content: [
        { type: "text", text: "look" },
        { type: "image_url", image_url: { url: "data:text/plain,hello" } },
      ],
    };
    await createAdapter("anthropic", CFG).send([broken]);
    // A plain last message becomes a one-block message for the breakpoint.
    assert.deepEqual(sentBody()["messages"], [
      { role: "user", content: [{ type: "text", text: "look", cache_control: { type: "ephemeral" } }] },
    ]);
    await createAdapter("google", CFG).send([broken]);
    assert.deepEqual(sentBody()["contents"], [{ role: "user", parts: [{ text: "look" }] }]);
  });
});

describe("Google thought parts", () => {
  it("thought text goes to reasoning, answer text to the message", async () => {
    stream = [
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"weighing it up","thought":true},{"text":"a cat"}]}}]}',
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":" on a mat"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":4}}',
      "",
    ].join("\n\n");
    const reasoning: string[] = [];
    const deltas: string[] = [];
    const answer = await createAdapter("google", CFG).send([PHOTO], {
      onReasoning: (text) => reasoning.push(text),
      onDelta: (text) => deltas.push(text),
    });
    assert.deepEqual(reasoning, ["weighing it up"]);
    assert.deepEqual(deltas, ["a cat", " on a mat"]);
    assert.equal(answer.message.content, "a cat on a mat");
    assert.deepEqual(answer.usage, { inputTokens: 10, outputTokens: 4 });
  });

  it("listening for reasoning asks Gemini for thought summaries", async () => {
    stream =
      'data: {"type":"message_stop"}\n\n' +
      'data: {"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}]}\n\n' +
      "data: [DONE]\n\n";
    await createAdapter("google", CFG).send([PHOTO], { onReasoning: () => undefined });
    assert.deepEqual(sentBody()["generationConfig"], {
      thinkingConfig: { includeThoughts: true },
    });
    // Without a listener nothing is asked for: the request is unchanged.
    await createAdapter("google", CFG).send([PHOTO]);
    assert.equal("generationConfig" in sentBody(), false);
  });

  it("includeThoughts merges with an effort budget instead of replacing it", async () => {
    stream =
      'data: {"type":"message_stop"}\n\n' +
      'data: {"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}]}\n\n' +
      "data: [DONE]\n\n";
    await createAdapter("google", CFG).send([PHOTO], {
      effort: "low",
      maxTokens: 512,
      onReasoning: () => undefined,
    });
    assert.deepEqual(sentBody()["generationConfig"], {
      maxOutputTokens: 512,
      thinkingConfig: { thinkingBudget: 1024, includeThoughts: true },
    });
  });
});

describe("parseImageUrl", () => {
  it("splits data URLs and passes remote URLs through", () => {
    assert.deepEqual(parseImageUrl(`data:image/jpeg;base64,${PNG}`), {
      kind: "base64",
      mediaType: "image/jpeg",
      data: PNG,
    });
    assert.deepEqual(parseImageUrl("https://example.test/a.png"), {
      kind: "url",
      url: "https://example.test/a.png",
    });
  });

  it("refuses what no adapter can carry", () => {
    assert.equal(parseImageUrl(""), null);
    assert.equal(parseImageUrl("data:image/png;base64,"), null);
    assert.equal(parseImageUrl("data:image/png,raw"), null);
    assert.equal(parseImageUrl("file:///tmp/cat.png"), null);
  });
});
