/**
 * The background-process tool in a real turn.
 *
 * The model asks for `process` with a real command; the real runner, store and
 * ProcessRegistry execute it, the process runs detached, and the registry ends
 * up holding its output and status. This is the step between "the registry is
 * unit-tested" and "a turn can start a job and come back to it".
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
import { ProcessRegistry, createProcessTool } from "../src/tools/processes.js";

const CHAIN = "chain-process";
const NODE = "node-process";
const SESSION = "session-process";

function append(store: EventStore, type: Event["type"], data: unknown): void {
  store.append(CHAIN, { id: randomUUID(), node: NODE, type, data });
}

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("condition did not become true in time");
}

test("a turn starts a real background job and the registry keeps its output", async () => {
  const registry = new ProcessRegistry();
  const stub = await createStubProvider([
    {
      chunks: [
        {
          id: "call-1",
          name: "process",
          arguments: JSON.stringify({ action: "start", command: "sh -c 'echo job-marker-42'" }),
        },
      ],
    },
    { chunks: [{ content: "Started it." }] },
  ]);
  try {
    await withTempDir(async (dir) => {
      const store = EventStore.open(":memory:");
      try {
        append(store, "session", { id: SESSION, title: "Run a job" });
        append(store, "message", { text: "start the watcher", session: SESSION });

        await runTurn({
          store,
          chain: CHAIN,
          node: NODE,
          provider: { baseUrl: stub.baseUrl, apiKey: "", model: "stub-model" },
          cwd: dir,
          systemPrompt: "You are Roan.",
          tools: [...allTools(), createProcessTool(registry)],
          session: SESSION,
          onAppend: () => undefined,
        });

        await waitFor(() => registry.list()[0]?.status !== "running");
        const job = registry.list()[0];
        assert.ok(job, "the turn should leave one job in the registry");
        assert.equal(job.command, "sh -c 'echo job-marker-42'");
        assert.equal(job.status, "exited");
        assert.match(job.output, /job-marker-42/);
        assert.equal(registry.takeFinished().length, 1, "the next turn is told once that it ended");
        assert.equal(registry.takeFinished().length, 0, "and not twice");
      } finally {
        store.close();
      }
    }, "roan-process-");
  } finally {
    await stub.close();
  }
});
