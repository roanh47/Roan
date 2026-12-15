import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ProviderError } from "../providers/adapter.js";
import type { ChatMessage } from "../types.js";
import { compressForOverflow, isContextOverflow, OVERFLOW_KEEP_CHARS } from "./overflow.js";

describe("context overflow detection", () => {
  it("recognises provider wordings on 400 and 413", () => {
    for (const message of [
      "context_length_exceeded",
      "This model's maximum context length is 8192 tokens",
      "prompt is too long",
      "Request too large",
      "too many tokens in request",
    ]) {
      assert.equal(isContextOverflow(new ProviderError("p", message, 400)), true, message);
      assert.equal(isContextOverflow(new ProviderError("p", message, 413)), true, message);
    }
  });

  it("a null status still counts when the wording matches", () => {
    assert.equal(isContextOverflow(new ProviderError("p", "context window exceeded")), true);
  });

  it("other statuses keep their own path even with matching words", () => {
    for (const status of [401, 403, 404, 429, 500]) {
      assert.equal(
        isContextOverflow(new ProviderError("p", "context length exceeded", status)),
        false,
        String(status),
      );
    }
  });

  it("a plain 400 without overflow wording is not overflow", () => {
    assert.equal(isContextOverflow(new ProviderError("p", "invalid tool schema", 400)), false);
    assert.equal(isContextOverflow(new ProviderError("p", "bad api key", 400)), false);
  });

  it("non-provider errors are never overflow", () => {
    assert.equal(isContextOverflow(new Error("context length exceeded")), false);
    assert.equal(isContextOverflow("context length exceeded"), false);
    assert.equal(isContextOverflow(null), false);
    assert.equal(isContextOverflow(undefined), false);
  });
});

describe("overflow compression", () => {
  it("returns null when nothing is long enough to shrink", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "s".repeat(OVERFLOW_KEEP_CHARS + 100) },
      { role: "user", content: "short" },
      { role: "assistant", content: null },
      {
        role: "user",
        content: [{ type: "text", text: "x".repeat(OVERFLOW_KEEP_CHARS + 100) }],
      },
    ];
    assert.equal(compressForOverflow(messages), null);
    assert.equal(compressForOverflow([]), null);
  });

  it("trims long bodies, says how much was cut, and keeps the shape", () => {
    const long = "word ".repeat(200); // 1000 chars
    const messages: ChatMessage[] = [
      { role: "system", content: "s".repeat(1000) },
      { role: "user", content: long },
      { role: "tool", tool_call_id: "call-1", name: "read_file", content: long },
      { role: "assistant", content: "short" },
    ];
    const out = compressForOverflow(messages);
    assert.ok(out !== null);
    assert.equal(out.length, 4);
    // The system prompt is never trimmed.
    assert.equal(out[0]?.content, "s".repeat(1000));
    assert.match(String(out[1]?.content), /\[600 characters trimmed to fit the window\]$/);
    assert.ok(String(out[1]?.content).length < long.length);
    // Tool identity survives so the provider still sees a valid exchange.
    assert.equal(out[2]?.tool_call_id, "call-1");
    assert.equal(out[2]?.name, "read_file");
    assert.equal(out[3]?.content, "short");
    // The input is not mutated.
    assert.equal(messages[1]?.content, long);
  });

  it("a message exactly at the keep limit is left alone", () => {
    const exact: ChatMessage[] = [{ role: "user", content: "x".repeat(OVERFLOW_KEEP_CHARS) }];
    assert.equal(compressForOverflow(exact), null);
    const oneOver: ChatMessage[] = [
      { role: "user", content: "x".repeat(OVERFLOW_KEEP_CHARS + 1) },
    ];
    const out = compressForOverflow(oneOver);
    assert.ok(out !== null);
    assert.match(String(out[0]?.content), /\[1 characters trimmed/);
  });

  it("honours a custom keep length and flattens whitespace in the kept head", () => {
    const messages: ChatMessage[] = [{ role: "user", content: "a\n\n  b\t c " + "d".repeat(100) }];
    const out = compressForOverflow(messages, 10);
    assert.ok(out !== null);
    assert.ok(!String(out[0]?.content).slice(0, 10).includes("\n"));
  });
});
