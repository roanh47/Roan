/**
 * Anthropic prompt caching, checked in the request body and the usage that
 * comes back. `fetch` is replaced; nothing leaves the process and no key
 * is involved.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { ChatMessage } from "../types.js";
import { createAnthropicAdapter } from "./anthropic.js";

const CFG = { baseUrl: "http://127.0.0.1:9/v1", apiKey: "", model: "claude-test" };
const CACHE = { type: "ephemeral" };

const realFetch = globalThis.fetch;
let bodies: Record<string, unknown>[] = [];
let reply = "";

function sse(events: readonly Record<string, unknown>[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

beforeEach(() => {
  bodies = [];
  reply = sse([
    {
      type: "message_start",
      message: {
        usage: {
          input_tokens: 120,
          cache_creation_input_tokens: 900,
          cache_read_input_tokens: 4000,
          output_tokens: 1,
        },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } },
    { type: "message_delta", usage: { output_tokens: 42 } },
    { type: "message_stop" },
  ]);
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>);
    return new Response(reply, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const TOOLS = [
  { type: "function", function: { name: "read_file", description: "read", parameters: { type: "object" } } },
  { type: "function", function: { name: "run_shell", description: "run", parameters: { type: "object" } } },
];

describe("anthropic prompt caching", () => {
  it("breakpoints ride the last tool, the system block and the last message", async () => {
    const adapter = createAnthropicAdapter(CFG);
    const messages: ChatMessage[] = [
      { role: "system", content: "You are Roan." },
      { role: "user", content: "first question" },
      { role: "assistant", content: "first answer" },
      { role: "user", content: "second question" },
    ];
    const response = await adapter.send(messages, { tools: TOOLS });
    assert.equal(response.message.content, "hello");

    const body = bodies.at(-1);
    assert.ok(body !== undefined);
    assert.deepEqual(body["system"], [{ type: "text", text: "You are Roan.", cache_control: CACHE }]);

    const tools = body["tools"] as Record<string, unknown>[];
    assert.equal(tools.length, 2);
    assert.equal("cache_control" in (tools[0] ?? {}), false, "only the last tool is a breakpoint");
    assert.deepEqual(tools[1]?.["cache_control"], CACHE);

    const wire = body["messages"] as { role: string; content: unknown }[];
    assert.equal(wire.length, 3);
    assert.equal(wire[0]?.content, "first question", "earlier messages keep their plain shape");
    assert.deepEqual(wire[2]?.content, [
      { type: "text", text: "second question", cache_control: CACHE },
    ]);
  });

  it("a tool-result tail carries the breakpoint on its last block", async () => {
    const adapter = createAnthropicAdapter(CFG);
    await adapter.send(
      [
        { role: "user", content: "look" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{}" } }],
        },
        { role: "tool", content: "file contents", tool_call_id: "call_1" },
      ],
      { tools: TOOLS },
    );
    const wire = (bodies.at(-1)?.["messages"] ?? []) as { role: string; content: unknown }[];
    const tail = wire.at(-1);
    assert.equal(tail?.role, "user");
    assert.deepEqual(tail?.content, [
      { type: "tool_result", tool_use_id: "call_1", content: "file contents", cache_control: CACHE },
    ]);
    // No system prompt was given, so no system breakpoint is invented.
    assert.equal("system" in (bodies.at(-1) ?? {}), false);
  });

  it("cache usage is parsed separately from the uncached input", async () => {
    const adapter = createAnthropicAdapter(CFG);
    const response = await adapter.send([{ role: "user", content: "hi" }]);
    assert.deepEqual(response.usage, {
      inputTokens: 120,
      outputTokens: 42,
      cacheCreationTokens: 900,
      cacheReadTokens: 4000,
    });
  });

  it("no cache counts reported means no cache fields, not zeros", async () => {
    reply = sse([
      { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 1 } } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
      { type: "message_delta", usage: { output_tokens: 3 } },
      { type: "message_stop" },
    ]);
    const adapter = createAnthropicAdapter(CFG);
    const response = await adapter.send([{ role: "user", content: "hi" }]);
    assert.deepEqual(response.usage, { inputTokens: 10, outputTokens: 3 });
  });
});
