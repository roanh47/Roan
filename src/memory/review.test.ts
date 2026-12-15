import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Event } from "../protocol/types.js";
import {
  foldFacts,
  foldMemoryCandidates,
  memoryCandidatePayload,
  memoryDecisionPayload,
  memoryKnownTexts,
  pendingMemoryCandidates,
} from "./fold.js";

function memory(seq: number, data: Record<string, unknown>): Event {
  return { v: 1, chain: "c", seq, id: `m-${String(seq)}`, node: "node-a", ts: seq * 1000, type: "memory", data } as Event;
}

const candidate = (seq: number, id: string, text: string): Event =>
  memory(seq, memoryCandidatePayload({ text, source: "session-7" }, id));

describe("memory review queue", () => {
  it("a candidate is pending with provenance and is not remembered yet", () => {
    const events = [candidate(1, "c1", "The server runs Debian")];
    assert.deepEqual(foldFacts(events), []);
    const pending = pendingMemoryCandidates(events);
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.source, "session-7");
    assert.equal(pending[0]?.node, "node-a");
    assert.equal(pending[0]?.seq, 1);
    assert.equal(pending[0]?.status, "pending");
  });

  it("a candidate cannot approve itself in its own payload", () => {
    const events = [memory(1, { kind: "memory_candidate", id: "c1", text: "Sneaky fact", status: "approved" })];
    assert.equal(pendingMemoryCandidates(events).length, 1);
    assert.deepEqual(foldFacts(events), []);
  });

  it("approval applies the fact at the approval seq; an edit lands instead", () => {
    const events = [
      memory(1, { text: "Uses Neovim" }),
      candidate(2, "c1", "The server runs Debian"),
      candidate(3, "c2", "Likes short answers alot"),
      memory(4, memoryDecisionPayload("c1", "approved")),
      memory(5, memoryDecisionPayload("c2", "approved", "Likes short answers")),
    ];
    assert.deepEqual(foldFacts(events), [
      { text: "Uses Neovim", seq: 1 },
      { text: "The server runs Debian", seq: 4 },
      { text: "Likes short answers", seq: 5 },
    ]);
    const folded = foldMemoryCandidates(events);
    assert.equal(folded[1]?.finalText, "Likes short answers");
    assert.equal(folded[1]?.status, "approved");
  });

  it("rejection is final and the wording is not proposed again", () => {
    const events = [
      candidate(1, "c1", "The server runs Debian"),
      memory(2, memoryDecisionPayload("c1", "rejected")),
      memory(3, memoryDecisionPayload("c1", "approved")),
    ];
    assert.deepEqual(foldFacts(events), []);
    assert.equal(foldMemoryCandidates(events)[0]?.status, "rejected");
    assert.ok(memoryKnownTexts(events).includes("The server runs Debian"));
  });

  it("the first decision wins and unknown ids decide nothing", () => {
    const events = [
      candidate(1, "c1", "The server runs Debian"),
      memory(2, memoryDecisionPayload("nope", "approved")),
      memory(3, memoryDecisionPayload("c1", "approved")),
      memory(4, memoryDecisionPayload("c1", "rejected")),
    ];
    assert.deepEqual(foldFacts(events).map((fact) => fact.text), ["The server runs Debian"]);
  });

  it("forgetting an approved candidate removes it like any fact", () => {
    const events = [
      candidate(1, "c1", "The server runs Debian"),
      memory(2, memoryDecisionPayload("c1", "approved")),
      memory(3, { text: "the server runs debian", forgotten: true }),
    ];
    assert.deepEqual(foldFacts(events), []);
  });

  it("pending wordings count as known so the distiller does not repeat them", () => {
    const events = [candidate(1, "c1", "The server runs Debian")];
    assert.ok(memoryKnownTexts(events).includes("The server runs Debian"));
  });

  it("a reused candidate id does not rewrite the first candidate", () => {
    const events = [candidate(1, "c1", "First wording"), candidate(2, "c1", "Second wording")];
    assert.deepEqual(pendingMemoryCandidates(events).map((entry) => entry.text), ["First wording"]);
  });
});
