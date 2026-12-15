/**
 * The fallback model, walked end to end (M04/M03): a turn whose first
 * request fails before anything streamed is retried once on the fallback
 * model — on the same provider, or on another provider entirely — and a
 * fallback that also fails ends the turn instead of looping. The real
 * runner and store are used; only the providers are stubs.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { EventStore } from "../src/chain/store.js";
import { runTurn } from "../src/daemon/turn-runner.js";
import type { Event } from "../src/protocol/types.js";
import { createStubProvider, type StubProvider } from "../src/testing/stub-provider.js";
import { withTempDir } from "../src/testing/temp-dir.js";

const CHAIN = "chain-fallback";
const NODE = "test-node";
const SESSION = "session-fallback";

function seedSession(): EventStore {
  const store = EventStore.open(":memory:");
  const append = (type: Event["type"], data: unknown): void => {
    store.append(CHAIN, { id: randomUUID(), node: NODE, type, data });
  };
  append("session", { id: SESSION, title: "Fallback" });
  append("message", { text: "Say hi", session: SESSION });
  return store;
}

async function runOneTurn(stub: StubProvider, store: EventStore, dir: string): Promise<void> {
  await runTurn(
    {
      store,
      chain: CHAIN,
      node: NODE,
      provider: { baseUrl: stub.baseUrl, apiKey: "test-key", model: "primary-model" },
      fallback: { baseUrl: stub.baseUrl, apiKey: "test-key", model: "fallback-model" },
      cwd: dir,
      systemPrompt: "You are Roan.",
      tools: [],
      session: SESSION,
      onAppend: () => undefined,
    },
    "Say hi",
  );
}

/** The model each request actually asked for, in order. */
function modelsAsked(stub: StubProvider): unknown[] {
  return stub.requests.map((request) => {
    const body = request.body;
    return typeof body === "object" && body !== null
      ? (body as { model?: unknown }).model
      : undefined;
  });
}

function eventsOf(store: EventStore, type: string): Event[] {
  return (store.read(CHAIN, 1, 100_000) as unknown as Event[]).filter(
    (event) => event.type === type,
  );
}

test("a failed first request is retried once on the fallback model", async () => {
  const stub = await createStubProvider([
    { error: { status: 400, body: '{"error":{"message":"primary is down"}}' } },
    { chunks: [{ content: "Hello from the fallback." }] },
  ]);
  try {
    await withTempDir(async (dir) => {
      const store = seedSession();
      try {
        await runOneTurn(stub, store, dir);
        assert.deepEqual(modelsAsked(stub), ["primary-model", "fallback-model"]);
        const answers = eventsOf(store, "assistant");
        assert.equal(answers.length, 1);
        assert.deepEqual(answers[0]?.data, {
          text: "Hello from the fallback.",
          session: SESSION,
        });
        assert.equal(eventsOf(store, "turn_end").length, 1);
      } finally {
        store.close();
      }
    }, "roan-fallback-");
  } finally {
    await stub.close();
  }
});

test("a fallback that also fails is tried exactly once, then the turn ends", async () => {
  const stub = await createStubProvider([
    { error: { status: 400, body: '{"error":{"message":"primary is down"}}' } },
    { error: { status: 400, body: '{"error":{"message":"fallback is down too"}}' } },
    { chunks: [{ content: "never reached" }] },
  ]);
  try {
    await withTempDir(async (dir) => {
      const store = seedSession();
      try {
        await runOneTurn(stub, store, dir);
        assert.deepEqual(modelsAsked(stub), ["primary-model", "fallback-model"]);
        assert.equal(eventsOf(store, "assistant").length, 0);
        const errors = eventsOf(store, "error").map((event) =>
          typeof event.data === "object" && event.data !== null
            ? String((event.data as { message?: unknown }).message)
            : "",
        );
        assert.ok(
          errors.some((message) => message.includes("fallback is down too")),
          `the fallback failure is the one surfaced, got: ${errors.join(" | ")}`,
        );
        assert.equal(eventsOf(store, "turn_end").length, 1);
      } finally {
        store.close();
      }
    }, "roan-fallback-fail-");
  } finally {
    await stub.close();
  }
});

test("a failed provider falls back to a model on another provider", async () => {
  const primary = await createStubProvider([
    { error: { status: 400, body: '{"error":{"message":"provider A is down"}}' } },
  ]);
  const spare = await createStubProvider([
    { chunks: [{ content: "Hello from provider B." }] },
  ]);
  try {
    await withTempDir(async (dir) => {
      const store = seedSession();
      try {
        await runTurn(
          {
            store,
            chain: CHAIN,
            node: NODE,
            provider: { baseUrl: primary.baseUrl, apiKey: "key-a", model: "model-a", providerId: "lmstudio" },
            fallback: { baseUrl: spare.baseUrl, apiKey: "key-b", model: "model-b", providerId: "lmstudio" },
            cwd: dir,
            systemPrompt: "You are Roan.",
            tools: [],
            session: SESSION,
            onAppend: () => undefined,
          },
          "Say hi",
        );
        assert.deepEqual(modelsAsked(primary), ["model-a"], "provider A saw only the first request");
        assert.deepEqual(modelsAsked(spare), ["model-b"], "provider B answered the retry");
        const answers = eventsOf(store, "assistant");
        assert.equal(answers.length, 1);
        assert.match(String((answers[0]?.data as { text?: unknown }).text), /provider B/);
      } finally {
        store.close();
      }
    }, "roan-fallback-cross-");
  } finally {
    await primary.close();
    await spare.close();
  }
});
