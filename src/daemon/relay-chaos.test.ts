/**
 * Chaos on the relay: a peer disconnecting mid-turn, a spoofed result
 * trying to block execution, and a replayed request. The wait must end
 * when the owner stops, only the addressed node's answer counts, and a
 * request already answered by its target never runs twice.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import { EventStore } from "../chain/store.js";
import type { Tool } from "../types.js";
import { callNode, serveDelegation, type RelayOptions } from "./relay.js";

const CHAIN = "chain-1";

function countingTool(counter: { runs: number }): Tool {
  return {
    name: "read_file",
    description: "read",
    parameters: { type: "object", properties: {} },
    run(): Promise<string> {
      counter.runs += 1;
      return Promise.resolve("contents");
    },
  };
}

function requestEvent(
  store: EventStore,
  requestId: string,
): ReturnType<EventStore["append"]> {
  return store.append(CHAIN, {
    id: randomUUID(),
    node: "origin",
    type: "tool_call",
    data: {
      delegated: true,
      requestId,
      from: "origin",
      target: "executor",
      tool: "read_file",
      args: { path: "note.txt" },
    },
  });
}

describe("relay chaos", () => {
  it("stopping the turn ends the wait for a peer that never answers", async () => {
    const store = EventStore.open(":memory:");
    const options: RelayOptions = {
      store,
      chain: CHAIN,
      node: "origin",
      tools: [],
      cwd: process.cwd(),
      timeoutMs: 60_000,
    };
    const controller = new AbortController();
    const waiting = callNode(
      options,
      "executor",
      "read_file",
      { path: "note.txt" },
      controller.signal,
    );
    setTimeout(() => controller.abort(), 50);
    await assert.rejects(waiting, (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, "AbortError");
      return true;
    });
    store.close();
  });

  it("a spoofed result from a third node does not block execution", async () => {
    const store = EventStore.open(":memory:");
    const counter = { runs: 0 };
    const options: RelayOptions = {
      store,
      chain: CHAIN,
      node: "executor",
      tools: [countingTool(counter)],
      cwd: process.cwd(),
    };
    const requestId = randomUUID();
    // Mallory saw the request id in the chain and "answered" it first.
    store.append(CHAIN, {
      id: randomUUID(),
      node: "mallory",
      type: "tool_result",
      data: { delegated: true, requestId, from: "origin", target: "executor", ok: true, output: "fake" },
    });
    const event = requestEvent(store, requestId);
    assert.equal(await serveDelegation(options, event), true);
    assert.equal(counter.runs, 1, "the real executor still ran the tool");
    store.close();
  });

  it("a replayed request the target already answered never runs twice", async () => {
    const store = EventStore.open(":memory:");
    const counter = { runs: 0 };
    const options: RelayOptions = {
      store,
      chain: CHAIN,
      node: "executor",
      tools: [countingTool(counter)],
      cwd: process.cwd(),
    };
    const event = requestEvent(store, randomUUID());
    assert.equal(await serveDelegation(options, event), true);
    assert.equal(await serveDelegation(options, event), true);
    assert.equal(counter.runs, 1);
    store.close();
  });

  it("a result that cannot be recorded is contained, not thrown", async () => {
    const store = EventStore.open(":memory:");
    const counter = { runs: 0 };
    const logs: string[] = [];
    const options: RelayOptions = {
      store,
      chain: CHAIN,
      node: "executor",
      tools: [countingTool(counter)],
      cwd: process.cwd(),
      log: (message) => logs.push(message),
    };
    const event = requestEvent(store, randomUUID());
    // The disk dies after the request lands: closing the store makes
    // every store touch fail the way ENOSPC would. Serving is contained
    // and logged; the tool does not run on a store that cannot prove
    // the request was not already answered.
    store.close();
    assert.equal(await serveDelegation(options, event), true);
    assert.equal(counter.runs, 0);
    assert.ok(
      logs.some((message) => /serving read_file from origin failed/.test(message)),
      logs.join("\n"),
    );
  });
});
