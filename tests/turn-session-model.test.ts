/**
 * A conversation's own model reaches the wire.
 *
 * The daemon folds `session_model` events before every turn and hands the
 * result to the runner; this test takes the same fold and proves the runner
 * asks the stub provider with that exact model, while another conversation
 * keeps the default.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { EventStore } from "../src/chain/store.js";
import { modelForSession } from "../src/chain/session-model.js";
import { runTurn } from "../src/daemon/turn-runner.js";
import type { Event } from "../src/protocol/types.js";
import { createStubProvider } from "../src/testing/stub-provider.js";
import { withTempDir } from "../src/testing/temp-dir.js";

const CHAIN = "chain-session-model";
const NODE = "node-session-model";

function append(store: EventStore, type: Event["type"], data: unknown): void {
  store.append(CHAIN, { id: randomUUID(), node: NODE, type, data });
}

test("a conversation's model is the one the turn asks for", async () => {
  const stub = await createStubProvider([{ chunks: [{ content: "one" }] }, { chunks: [{ content: "two" }] }]);
  try {
    await withTempDir(async (dir) => {
      const store = EventStore.open(":memory:");
      try {
        append(store, "session", { id: "chat-a", title: "A" });
        append(store, "session", { id: "chat-b", title: "B" });
        append(store, "message", { text: "first", session: "chat-a" });
        append(store, "session_model", { session: "chat-a", model: "cheap-model" });
        append(store, "message", { text: "second", session: "chat-b" });

        const events = store.read(CHAIN, 1, 10_000) as unknown as Event[];
        const provider = (model: string) => ({ baseUrl: stub.baseUrl, apiKey: "", model });

        await runTurn({
          store,
          chain: CHAIN,
          node: NODE,
          provider: provider(modelForSession(events, "chat-a", "default-model")),
          cwd: dir,
          systemPrompt: "You are Roan.",
          tools: [],
          session: "chat-a",
          onAppend: () => undefined,
        });
        await runTurn({
          store,
          chain: CHAIN,
          node: NODE,
          provider: provider(modelForSession(events, "chat-b", "default-model")),
          cwd: dir,
          systemPrompt: "You are Roan.",
          tools: [],
          session: "chat-b",
          onAppend: () => undefined,
        });

        const asked = stub.requests.map((request) => {
          const body = request.body as { model?: unknown } | null;
          return typeof body?.model === "string" ? body.model : "";
        });
        assert.equal(asked.length, 2);
        assert.equal(asked[0], "cheap-model", "chat-a should ask its own model");
        assert.equal(asked[1], "default-model", "chat-b should keep the default");
      } finally {
        store.close();
      }
    }, "roan-session-model-");
  } finally {
    await stub.close();
  }
});
