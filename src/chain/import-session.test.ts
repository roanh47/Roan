import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sessionMarkdown } from "./export-markdown.js";
import { importSession, parseSessionImport, parseSessionJsonl, parseSessionMarkdown } from "./import-session.js";
import { EventStore, type Event } from "./store.js";

describe("session import", () => {
  it("round-trips the markdown export shape", () => {
    const events = [
      { v: 1, chain: "c", seq: 1, id: "e1", node: "n", ts: 1, type: "session", data: { id: "s1", title: "Trip plans" } },
      { v: 1, chain: "c", seq: 2, id: "e2", node: "n", ts: 2, type: "message", data: { text: "where to?", session: "s1" } },
      { v: 1, chain: "c", seq: 3, id: "e3", node: "n", ts: 3, type: "assistant", data: { text: "Zwolle.", session: "s1" } },
    ] as unknown as Event[];
    const markdown = sessionMarkdown(events, "s1");
    const parsed = parseSessionMarkdown(markdown);
    assert.equal(parsed.title, "Trip plans");
    assert.deepEqual(parsed.turns, [
      { role: "owner", text: "where to?" },
      { role: "roan", text: "Zwolle." },
    ]);

    const store = EventStore.open(":memory:");
    try {
      const imported = importSession(store, "c", "n", parsed);
      assert.equal(imported.messages, 2);
      const landed = store.read("c", 1, 10);
      assert.deepEqual(landed.map((event) => event.type), ["session", "message", "assistant"]);
      assert.equal((landed[1]?.data as { session?: unknown }).session, imported.session);
    } finally {
      store.close();
    }
  });

  it("reads JSONL role lines and chain events, sniffed by content", () => {
    const roleLines = '{"role":"user","text":"hi"}\n{"role":"assistant","text":"hello"}\n';
    assert.deepEqual(parseSessionImport(roleLines).turns, [
      { role: "owner", text: "hi" },
      { role: "roan", text: "hello" },
    ]);
    const chainLines = [
      JSON.stringify({ type: "session", data: { id: "s", title: "Old chat" } }),
      JSON.stringify({ type: "message", data: { text: "q", session: "s" } }),
      JSON.stringify({ type: "assistant", data: { text: "a", session: "s" } }),
    ].join("\n");
    const parsed = parseSessionJsonl(chainLines);
    assert.equal(parsed.title, "Old chat");
    assert.equal(parsed.turns.length, 2);
  });

  it("refuses files with no turns, naming the expected shape", () => {
    assert.throws(() => parseSessionMarkdown("# Just a title\n\nsome prose\n"), /no conversation turns/);
    assert.throws(() => parseSessionJsonl('{"role":"system","text":"x"}\n'), /no conversation turns/);
    assert.throws(() => parseSessionJsonl("not json\n"), /line 1: not valid JSON/);
  });
});
