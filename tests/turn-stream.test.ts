/**
 * The answer arrives while the turn runs.
 *
 * The durable record stays the `assistant` event; this test pins the second
 * channel: every fragment the provider streams reaches `onStream` in order, so
 * the app can draw the answer before the turn closes.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { EventStore } from "../src/chain/store.js";
import { runTurn } from "../src/daemon/turn-runner.js";
import type { Event } from "../src/protocol/types.js";
import { createStubProvider } from "../src/testing/stub-provider.js";
import { withTempDir } from "../src/testing/temp-dir.js";
import { allTools } from "../src/tools.js";

const CHAIN = "chain-stream";
const NODE = "node-stream";
const SESSION = "session-stream";

function append(store: EventStore, type: Event["type"], data: unknown): void {
  store.append(CHAIN, { id: randomUUID(), node: NODE, type, data });
}

test("streamed fragments arrive in order and the durable answer is their sum", async () => {
  const stub = await createStubProvider([
    { chunks: [{ content: "Hello" }, { content: ", " }, { content: "world." }] },
  ]);

  try {
    await withTempDir(async (dir) => {
      const store = EventStore.open(":memory:");
      append(store, "session", { id: SESSION, title: "Stream" });
      append(store, "message", { text: "Say hello", session: SESSION });

      const parts: { kind: string; text: string }[] = [];
      try {
        await runTurn(
          {
            store,
            chain: CHAIN,
            node: NODE,
            provider: { baseUrl: stub.baseUrl, apiKey: "", model: "stub-model" },
            cwd: dir,
            systemPrompt: "You are Roan.",
            tools: allTools(),
            session: SESSION,
            onAppend: () => undefined,
            onStream: (part) => parts.push(part),
          },
          "Say hello",
        );

        assert.deepEqual(
          parts.map((part) => part.text),
          ["Hello", ", ", "world."],
        );
        assert.ok(parts.every((part) => part.kind === "assistant"));
        assert.equal(parts.map((part) => part.text).join(""), "Hello, world.");

        const events = store.read(CHAIN, 1, 10_000) as unknown as Event[];
        const answer = events.find((event) => event.type === "assistant");
        assert.ok(answer);
        assert.equal((answer.data as { text?: string }).text, "Hello, world.");
      } finally {
        store.close();
      }
    }, "roan-stream-");
  } finally {
    await stub.close();
  }
});
