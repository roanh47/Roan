import assert from "node:assert/strict";
import { test } from "node:test";

import { Agent } from "../agent.js";
import { createStubProvider, type StubProvider } from "../testing/stub-provider.js";
import type { Tool } from "../types.js";
import { DEFER_THRESHOLD } from "./tool-search.js";

/**
 * A stub-model turn over many tools: the first request carries stubs, the
 * model loads one schema through tool_search, the next request carries that
 * schema in full, and the loaded tool then runs. A direct call before
 * loading is refused with the instruction instead of executing.
 */

function tools(calls: string[]): Tool[] {
  return Array.from({ length: DEFER_THRESHOLD + 4 }, (_, index) => ({
    name: index === 0 ? "read_file" : `mcp_tool_${String(index)}`,
    description: `Does job ${String(index)}.`,
    parameters: {
      type: "object",
      properties: { [`arg_${String(index)}`]: { type: "string" } },
      required: [`arg_${String(index)}`],
    },
    run: async (args) => {
      calls.push(`mcp_tool_${String(index)}:${JSON.stringify(args)}`);
      return `job ${String(index)} done`;
    },
  }));
}

function toolSpecsOf(stub: StubProvider, index: number): string {
  const body = stub.requests[index]?.body as { tools?: unknown } | null;
  return JSON.stringify(body?.tools ?? []);
}

test("stub model loads a deferred schema via tool_search, then calls the tool", async () => {
  const calls: string[] = [];
  const stub = await createStubProvider([
    { chunks: [{ id: "c1", name: "tool_search", arguments: '{"load":["mcp_tool_2"]}' }] },
    { chunks: [{ id: "c2", name: "mcp_tool_2", arguments: '{"arg_2":"x"}' }] },
    { chunks: [{ content: "Done." }] },
  ]);
  try {
    const agent = new Agent({
      provider: { baseUrl: stub.baseUrl, apiKey: "test-key", model: "stub-model" },
      tools: tools(calls),
      systemPrompt: "You are Roan.",
      cwd: process.cwd(),
    });
    assert.equal(await agent.send("Use job 2"), "Done.");
    assert.deepEqual(calls, ['mcp_tool_2:{"arg_2":"x"}']);
    // First request: stub only. Second: the loaded schema rides in full,
    // the still-unloaded neighbour stays a stub.
    assert.doesNotMatch(toolSpecsOf(stub, 0), /arg_2/);
    assert.match(toolSpecsOf(stub, 1), /arg_2/);
    assert.doesNotMatch(toolSpecsOf(stub, 1), /arg_3/);
  } finally {
    await stub.close();
  }
});

test("calling a deferred tool before loading it is refused, not executed", async () => {
  const calls: string[] = [];
  const stub = await createStubProvider([
    { chunks: [{ id: "c1", name: "mcp_tool_2", arguments: '{"arg_2":"x"}' }] },
    { chunks: [{ content: "I need to load it first." }] },
  ]);
  try {
    const agent = new Agent({
      provider: { baseUrl: stub.baseUrl, apiKey: "test-key", model: "stub-model" },
      tools: tools(calls),
      systemPrompt: "You are Roan.",
      cwd: process.cwd(),
    });
    assert.equal(await agent.send("Use job 2"), "I need to load it first.");
    assert.deepEqual(calls, []);
    const second = JSON.stringify(stub.requests[1]?.body ?? {});
    assert.match(second, /is deferred: its schema is not loaded yet/);
  } finally {
    await stub.close();
  }
});

test("few tools keep identical specs: no tool_search is injected", async () => {
  const stub = await createStubProvider([{ chunks: [{ content: "Hi." }] }]);
  try {
    const agent = new Agent({
      provider: { baseUrl: stub.baseUrl, apiKey: "test-key", model: "stub-model" },
      tools: tools([]).slice(0, 3),
      systemPrompt: "You are Roan.",
      cwd: process.cwd(),
    });
    assert.equal(await agent.send("Hi"), "Hi.");
    assert.doesNotMatch(toolSpecsOf(stub, 0), /tool_search/);
    assert.match(toolSpecsOf(stub, 0), /arg_2/);
  } finally {
    await stub.close();
  }
});
