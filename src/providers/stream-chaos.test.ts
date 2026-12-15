/**
 * Chaos on provider streams: malformed chunks, truncated answers and
 * tool calls, error chunks, endless lines. A partial answer must never be
 * stored as final, a half-written tool call must never run, and no chunk
 * shape may throw a raw TypeError out of an adapter. `fetch` is replaced;
 * nothing leaves the process and no key is involved.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { ProviderError } from "./adapter.js";
import { createAnthropicAdapter } from "./anthropic.js";
import { createGoogleAdapter } from "./google.js";
import { createOpenAiCompatAdapter } from "./openai-compat.js";

const CFG = { baseUrl: "http://127.0.0.1:9/v1", apiKey: "", model: "test-model" };
const MESSAGES = [{ role: "user" as const, content: "hi" }];
const realFetch = globalThis.fetch;

function serve(body: string | ReadableStream<Uint8Array>): void {
  globalThis.fetch = (async () =>
    new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("openai-compat stream chaos", () => {
  it("malformed chunks are ignored, not thrown", async () => {
    serve(
      [
        "data: null",
        "data: []",
        'data: {"choices":"nope"}',
        'data: {"choices":[null]}',
        'data: {"choices":[{"delta":{"content":123,"tool_calls":{}}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[null,{"index":"x"},{"index":-1}]}}]}',
        'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}',
        "data: [DONE]",
        "",
      ].join("\n\n"),
    );
    const response = await createOpenAiCompatAdapter(CFG).send(MESSAGES);
    assert.equal(response.message.content, "hello");
    assert.equal(response.message.tool_calls, undefined);
  });

  it("a stream that stops mid-tool-call is a named failure, not a partial call", async () => {
    serve(
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"write_file","arguments":"{\\"path\\":\\"/tmp/x\\",\\"content\\":\\"half"}}]}}]}\n\n',
    );
    await assert.rejects(
      createOpenAiCompatAdapter(CFG).send(MESSAGES),
      (error: unknown) => error instanceof ProviderError && /ended early/.test(error.message),
    );
  });

  it("an error chunk mid-stream fails by name", async () => {
    serve(
      'data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: {"error":{"message":"upstream died"}}\n\n',
    );
    await assert.rejects(
      createOpenAiCompatAdapter(CFG).send(MESSAGES),
      (error: unknown) => error instanceof ProviderError && /upstream died/.test(error.message),
    );
  });

  it("insane usage counts are dropped, sane ones kept", async () => {
    serve(
      'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":-5,"completion_tokens":"lots"}}\n\ndata: [DONE]\n\n',
    );
    const response = await createOpenAiCompatAdapter(CFG).send(MESSAGES);
    assert.equal(response.usage, null);
  });

  it("a line that never terminates is cut at the bound", async () => {
    serve(`data: {"choices":[{"delta":{"content":"${"x".repeat(4_100_000)}"}}]}`);
    await assert.rejects(
      createOpenAiCompatAdapter(CFG).send(MESSAGES),
      (error: unknown) => error instanceof ProviderError && /line over/.test(error.message),
    );
  });

  it("a socket that dies mid-stream is an interruption, not a partial answer", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            'data: {"choices":[{"delta":{"content":"half an ans"}}]}\n\n',
          ),
        );
        controller.error(new Error("socket reset"));
      },
    });
    serve(body);
    await assert.rejects(
      createOpenAiCompatAdapter(CFG).send(MESSAGES),
      (error: unknown) => error instanceof ProviderError && /interrupted/.test(error.message),
    );
  });
});

describe("anthropic stream chaos", () => {
  function sse(events: readonly Record<string, unknown>[]): string {
    return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  }

  it("truncated tool arguments fail instead of running with invented {}", async () => {
    serve(
      sse([
        { type: "message_start", message: { usage: { input_tokens: 1 } } },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "t1", name: "write_file", input: {} },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: '{"path":"/tmp/x","content":"hal' },
        },
        { type: "message_stop" },
      ]),
    );
    await assert.rejects(
      createAnthropicAdapter(CFG).send(MESSAGES),
      (error: unknown) =>
        error instanceof ProviderError && /truncated mid-stream/.test(error.message),
    );
  });

  it("a replayed content_block_start does not run the tool twice", async () => {
    const start = {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "t1", name: "echo", input: {} },
    };
    serve(
      sse([
        { type: "message_start", message: { usage: { input_tokens: 1 } } },
        start,
        start,
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: "{}" },
        },
        { type: "message_stop" },
      ]),
    );
    const response = await createAnthropicAdapter(CFG).send(MESSAGES);
    assert.equal(response.message.tool_calls?.length, 1);
  });

  it("no message_stop means the answer is a fragment and is refused", async () => {
    serve(
      sse([
        { type: "message_start", message: { usage: { input_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "half" } },
      ]),
    );
    await assert.rejects(
      createAnthropicAdapter(CFG).send(MESSAGES),
      (error: unknown) => error instanceof ProviderError && /ended early/.test(error.message),
    );
  });
});

describe("google stream chaos", () => {
  it("malformed candidates and parts are ignored, not thrown", async () => {
    serve(
      [
        "data: null",
        'data: {"candidates":"nope"}',
        'data: {"candidates":[null,{"content":{"parts":"nope"}},{"content":{"parts":[null,{"text":42},{"functionCall":"nope"}]}}]}',
        'data: {"candidates":[{"content":{"parts":[{"text":"hello"}]},"finishReason":"STOP"}]}',
        "",
      ].join("\n\n"),
    );
    const response = await createGoogleAdapter(CFG).send(MESSAGES);
    assert.equal(response.message.content, "hello");
  });

  it("non-object function arguments fail by name", async () => {
    serve(
      'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"write_file","args":[1,2]}}]},"finishReason":"STOP"}]}\n\n',
    );
    await assert.rejects(
      createGoogleAdapter(CFG).send(MESSAGES),
      (error: unknown) =>
        error instanceof ProviderError && /not a JSON object/.test(error.message),
    );
  });

  it("no finishReason means the stream was cut and the fragment is refused", async () => {
    serve('data: {"candidates":[{"content":{"parts":[{"text":"half"}]}}]}\n\n');
    await assert.rejects(
      createGoogleAdapter(CFG).send(MESSAGES),
      (error: unknown) => error instanceof ProviderError && /ended early/.test(error.message),
    );
  });
});
