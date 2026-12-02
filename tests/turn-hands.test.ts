/**
 * The hands, in a real turn: a scripted model asks for `edit_file`, the runner
 * executes it through the real tool surface, and the file on disk changes.
 *
 * This is the difference between "the tool is registered" and "a turn can use
 * it": the real runner, the real store and the real tools are used; only the
 * model is fake.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { EventStore } from "../src/chain/store.js";
import { runTurn } from "../src/daemon/turn-runner.js";
import type { Event } from "../src/protocol/types.js";
import { createStubProvider } from "../src/testing/stub-provider.js";
import { withTempDir } from "../src/testing/temp-dir.js";
import { allTools } from "../src/tools.js";

const CHAIN = "chain-hands";
const NODE = "node-hands";
const SESSION = "session-hands";

function append(store: EventStore, type: Event["type"], data: unknown): void {
  store.append(CHAIN, { id: randomUUID(), node: NODE, type, data });
}

function seed(): EventStore {
  const store = EventStore.open(":memory:");
  append(store, "session", { id: SESSION, title: "Fix the greeting" });
  append(store, "message", { text: "Change hello to goodbye in greeting.txt", session: SESSION });
  return store;
}

test("a turn uses edit_file and the file changes on disk", async () => {
  const stub = await createStubProvider([
    {
      chunks: [
        { id: "call-1", name: "edit_file", arguments: JSON.stringify({ path: "greeting.txt", old_text: "hello", new_text: "goodbye" }) },
      ],
    },
    { chunks: [{ content: "Changed the greeting." }] },
  ]);

  try {
    await withTempDir(async (dir) => {
      await writeFile(join(dir, "greeting.txt"), "hello world\n", "utf8");
      const store = seed();
      try {
        await runTurn({
          store,
          chain: CHAIN,
          node: NODE,
          provider: { baseUrl: stub.baseUrl, apiKey: "", model: "stub-model" },
          cwd: dir,
          systemPrompt: "You are Roan.",
          tools: allTools(),
          session: SESSION,
          onAppend: () => undefined,
        });

        assert.equal(await readFile(join(dir, "greeting.txt"), "utf8"), "goodbye world\n");

        const events = store.read(CHAIN, 1, 10_000) as unknown as Event[];
        const call = events.find((event) => event.type === "tool_call");
        assert.ok(call, "the turn should record the tool call");
        assert.equal((call.data as { name?: string }).name, "edit_file");
        const result = events.find((event) => event.type === "tool_result");
        assert.ok(result, "the turn should record the tool result");
        assert.equal((result.data as { ok?: boolean }).ok, true);
        const answer = events.find((event) => event.type === "assistant");
        assert.ok(answer, "the turn should end with the model's answer");
      } finally {
        store.close();
      }
    }, "roan-hands-");
  } finally {
    await stub.close();
  }
});
