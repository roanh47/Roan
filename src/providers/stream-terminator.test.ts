/**
 * Stream terminators against a stub SSE server: some OpenAI-compatible
 * servers close the body without `[DONE]` or a finish_reason. Strict
 * (the default) refuses that as truncated and names the setting;
 * lenient (per-provider opt-in) accepts a clean end of body. A real
 * connection drop, a half-written tool call and lost answer text fail
 * in both modes — lenient is not "ignore truncation".
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { describe, it } from "node:test";

import { ProviderError, type ProviderConfig } from "./adapter.js";
import { createAnthropicAdapter } from "./anthropic.js";
import { createGoogleAdapter } from "./google.js";
import { createOpenAiCompatAdapter } from "./openai-compat.js";
import { parseStreamTerminatorMode } from "./stream-terminator.js";

const MESSAGES = [{ role: "user" as const, content: "hi" }];
const HELLO = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n';

/** Serves `body` as one SSE response, then closes the body cleanly. */
async function serve(body: string): Promise<{ cfg: ProviderConfig; close: () => Promise<void> }> {
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return {
    cfg: { baseUrl: `http://127.0.0.1:${String(address.port)}/v1`, apiKey: "", model: "test-model" },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function send(body: string, mode?: "strict" | "lenient"): Promise<unknown> {
  const { cfg, close } = await serve(body);
  try {
    const answer = await createOpenAiCompatAdapter({
      ...cfg,
      ...(mode !== undefined ? { streamTerminator: mode } : {}),
    }).send(MESSAGES);
    return answer.message.content;
  } finally {
    await close();
  }
}

async function rejects(body: string, mode: "strict" | "lenient", pattern: RegExp): Promise<void> {
  await assert.rejects(
    send(body, mode),
    (error: unknown) => error instanceof ProviderError && pattern.test(error.message),
  );
}

describe("openai-compat stream terminator", () => {
  it("strict (and the default) refuse a missing terminator and name the setting", async () => {
    await rejects(HELLO, "strict", /no \[DONE\] and no finish_reason arrived/);
    await rejects(HELLO, "strict", /Lenient stream ending.*Models & keys/);
    const { cfg, close } = await serve(HELLO);
    try {
      await assert.rejects(createOpenAiCompatAdapter(cfg).send(MESSAGES), /ended early/);
    } finally {
      await close();
    }
  });

  it("lenient accepts a clean end of body and synthesises the finish", async () => {
    assert.equal(await send(HELLO, "lenient"), "hello");
  });

  it("a finish_reason without [DONE] completes in both modes", async () => {
    const body =
      'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\n';
    assert.equal(await send(body, "strict"), "hello");
    assert.equal(await send(body, "lenient"), "hello");
  });

  it("[DONE] without a finish_reason completes in both modes", async () => {
    assert.equal(await send(`${HELLO}data: [DONE]\n\n`, "strict"), "hello");
    assert.equal(await send(`${HELLO}data: [DONE]\n\n`, "lenient"), "hello");
  });

  it("a lower-case [done] is a terminator only in lenient mode", async () => {
    assert.equal(await send(`${HELLO}data: [done]\n\n`, "lenient"), "hello");
    await rejects(`${HELLO}data: [done]\n\n`, "strict", /ended early/);
  });

  it("a truncated final finish chunk is tolerated leniently, refused strictly", async () => {
    const body = `${HELLO}data: {"choices":[{"delta":{},"finish_reason":"sto`;
    assert.equal(await send(body, "lenient"), "hello");
    await rejects(body, "strict", /ended early/);
  });

  it("a truncated chunk carrying answer text is lost content in both modes", async () => {
    const body = `${HELLO}data: {"choices":[{"delta":{"content":" wor`;
    await rejects(body, "lenient", /malformed chunk carrying answer text/);
    await rejects(body, "strict", /malformed chunk carrying answer text/);
  });

  it("empty final chunks end a lenient stream; strict still wants a terminator", async () => {
    for (const tail of [
      "data: {}\n\n",
      'data: {"choices":[]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":null}]}\n\n',
      "data:\n\n",
    ]) {
      assert.equal(await send(HELLO + tail, "lenient"), "hello", tail);
      await rejects(HELLO + tail, "strict", /ended early/);
    }
  });

  it("an empty stream is a dead server in both modes, not an empty answer", async () => {
    for (const body of ["", "data: {}\n\n", ": keep-alive\n\n"]) {
      await rejects(body, "lenient", /no answer chunk arrived/);
      await rejects(body, "strict", /no answer chunk arrived/);
    }
  });

  it("a complete tool call without a terminator runs only in lenient mode", async () => {
    const body =
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"echo","arguments":"{\\"text\\":\\"hi\\"}"}}]}}]}\n\n';
    const { cfg, close } = await serve(body);
    try {
      const answer = await createOpenAiCompatAdapter({ ...cfg, streamTerminator: "lenient" }).send(
        MESSAGES,
      );
      assert.equal(answer.message.tool_calls?.[0]?.function.name, "echo");
      assert.equal(answer.message.tool_calls?.[0]?.function.arguments, '{"text":"hi"}');
    } finally {
      await close();
    }
    await rejects(body, "strict", /ended early/);
  });

  it("a tool call cut off mid-arguments fails in both modes", async () => {
    const body =
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"write_file","arguments":"{\\"path\\":\\"/tmp/x\\",\\"content\\":\\"half"}}]}}]}\n\n';
    await rejects(body, "lenient", /tool call was cut off/);
    await rejects(body, "strict", /tool call was cut off/);
  });

  it("a connection drop mid-token is an interruption in both modes", async () => {
    // The server promises more body than it sends, then the socket dies:
    // a transport failure, not the clean close lenient mode trusts.
    const server: Server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream", "content-length": "9999" });
      res.write('data: {"choices":[{"delta":{"content":"half an ans');
      res.socket?.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const cfg: ProviderConfig = {
      baseUrl: `http://127.0.0.1:${String(address.port)}/v1`,
      apiKey: "",
      model: "test-model",
    };
    try {
      for (const mode of ["strict", "lenient"] as const) {
        await assert.rejects(
          createOpenAiCompatAdapter({ ...cfg, streamTerminator: mode }).send(MESSAGES),
          (error: unknown) => error instanceof ProviderError,
          mode,
        );
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("the other adapters judge the same boundary", () => {
  it("anthropic: no message_stop is lenient-only; truncated tool input fails both", async () => {
    const text =
      'data: {"type":"message_start","message":{"usage":{"input_tokens":1}}}\n\n' +
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n';
    const first = await serve(text);
    try {
      const answer = await createAnthropicAdapter({
        ...first.cfg,
        streamTerminator: "lenient",
      }).send(MESSAGES);
      assert.equal(answer.message.content, "hello");
      await assert.rejects(
        createAnthropicAdapter({ ...first.cfg, streamTerminator: "strict" }).send(MESSAGES),
        /no message_stop arrived.*Lenient stream ending/,
      );
    } finally {
      await first.close();
    }

    const tool =
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t1","name":"write_file","input":{}}}\n\n' +
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"/tmp/x\\""}}\n\n';
    const second = await serve(tool);
    try {
      await assert.rejects(
        createAnthropicAdapter({ ...second.cfg, streamTerminator: "lenient" }).send(MESSAGES),
        /tool call was cut off/,
      );
    } finally {
      await second.close();
    }
  });

  it("google: no finishReason is lenient-only; an empty stream fails both", async () => {
    const text = 'data: {"candidates":[{"content":{"parts":[{"text":"hello"}]}}]}\n\n';
    const first = await serve(text);
    try {
      const answer = await createGoogleAdapter({ ...first.cfg, streamTerminator: "lenient" }).send(
        MESSAGES,
      );
      assert.equal(answer.message.content, "hello");
      await assert.rejects(
        createGoogleAdapter({ ...first.cfg, streamTerminator: "strict" }).send(MESSAGES),
        /no finishReason arrived.*Lenient stream ending/,
      );
    } finally {
      await first.close();
    }

    const empty = await serve("");
    try {
      await assert.rejects(
        createGoogleAdapter({ ...empty.cfg, streamTerminator: "lenient" }).send(MESSAGES),
        /no answer chunk arrived/,
      );
    } finally {
      await empty.close();
    }
  });

  it("only the exact word lenient opts in", () => {
    assert.equal(parseStreamTerminatorMode("lenient"), "lenient");
    for (const value of ["strict", "Lenient", true, 1, null, undefined, {}]) {
      assert.equal(parseStreamTerminatorMode(value), "strict");
    }
  });
});
