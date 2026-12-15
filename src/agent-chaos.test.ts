/**
 * Chaos in the agent loop: a model that sends invalid tool arguments,
 * non-object arguments, or duplicate call ids. The tool must not run on
 * junk, the model must be told why in words it can act on, and the turn
 * must finish instead of wedging on its own transcript.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { Agent } from "./agent.js";
import type { AgentEvent, Tool } from "./types.js";
import { createStubProvider, type StubProvider } from "./testing/stub-provider.js";

function provider(stub: StubProvider) {
  return { baseUrl: stub.baseUrl, apiKey: "test-key", model: "stub-model" };
}

test("invalid tool argument JSON is answered, the tool never runs", async () => {
  let ran = 0;
  const tool: Tool = {
    name: "echo",
    description: "echo",
    parameters: { type: "object", properties: {} },
    run(): Promise<string> {
      ran += 1;
      return Promise.resolve("echoed");
    },
  };
  const stub = await createStubProvider([
    { chunks: [{ id: "c1", name: "echo", arguments: '{"text": "truncated' }] },
    { chunks: [{ content: "Understood." }] },
  ]);
  try {
    const events: AgentEvent[] = [];
    const agent = new Agent({
      provider: provider(stub),
      tools: [tool],
      systemPrompt: "You are Roan.",
      cwd: process.cwd(),
      onEvent: (event) => events.push(event),
    });
    assert.equal(await agent.send("go"), "Understood.");
    assert.equal(ran, 0);
    const end = events.find((event) => event.type === "tool_end");
    assert.ok(end !== undefined && end.type === "tool_end");
    assert.equal(end.ok, false);
    assert.match(end.output, /not valid JSON/);
  } finally {
    await stub.close();
  }
});

test("non-object tool arguments are answered, the tool never runs", async () => {
  let ran = 0;
  const tool: Tool = {
    name: "echo",
    description: "echo",
    parameters: { type: "object", properties: {} },
    run(): Promise<string> {
      ran += 1;
      return Promise.resolve("echoed");
    },
  };
  const stub = await createStubProvider([
    { chunks: [{ id: "c1", name: "echo", arguments: "[1,2,3]" }] },
    { chunks: [{ content: "Understood." }] },
  ]);
  try {
    const events: AgentEvent[] = [];
    const agent = new Agent({
      provider: provider(stub),
      tools: [tool],
      systemPrompt: "You are Roan.",
      cwd: process.cwd(),
      onEvent: (event) => events.push(event),
    });
    assert.equal(await agent.send("go"), "Understood.");
    assert.equal(ran, 0);
    const end = events.find((event) => event.type === "tool_end");
    assert.ok(end !== undefined && end.type === "tool_end");
    assert.match(end.output, /must be a JSON object/);
  } finally {
    await stub.close();
  }
});

test("duplicate call ids are made unique so both results land", async () => {
  const tool: Tool = {
    name: "echo",
    description: "echo",
    parameters: { type: "object", properties: {} },
    run(args): Promise<string> {
      return Promise.resolve(`echo:${String(args["n"])}`);
    },
  };
  const stub = await createStubProvider([
    {
      chunks: [
        { index: 0, id: "same", name: "echo", arguments: '{"n":1}' },
        { index: 1, id: "same", name: "echo", arguments: '{"n":2}' },
      ],
    },
    { chunks: [{ content: "Done." }] },
  ]);
  try {
    const agent = new Agent({
      provider: provider(stub),
      tools: [tool],
      systemPrompt: "You are Roan.",
      cwd: process.cwd(),
    });
    assert.equal(await agent.send("go"), "Done.");
    const results = agent.history.filter((message) => message.role === "tool");
    assert.deepEqual(
      results.map((message) => message.content),
      ["echo:1", "echo:2"],
    );
    assert.notEqual(results[0]?.tool_call_id, results[1]?.tool_call_id);
  } finally {
    await stub.close();
  }
});

test("a NaN step budget cannot spin the loop for ever", async () => {
  const tool: Tool = {
    name: "echo",
    description: "echo",
    parameters: { type: "object", properties: {} },
    run(): Promise<string> {
      return Promise.resolve("echoed");
    },
  };
  // The stub answers a tool call, then text; with a NaN budget the loop
  // still has to terminate on the text instead of comparing against NaN.
  const stub = await createStubProvider([
    { chunks: [{ id: "c1", name: "echo", arguments: "{}" }] },
    { chunks: [{ content: "Done." }] },
  ]);
  try {
    const agent = new Agent({
      provider: provider(stub),
      tools: [tool],
      systemPrompt: "You are Roan.",
      cwd: process.cwd(),
      maxSteps: Number.NaN,
    });
    assert.equal(await agent.send("go"), "Done.");
  } finally {
    await stub.close();
  }
});
