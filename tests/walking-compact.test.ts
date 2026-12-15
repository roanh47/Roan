/**
 * Manual compaction walked end to end against the stub: the compact frame
 * previews a summary (what will be summarised, estimated tokens before and
 * after) without changing anything, applying stores a compaction event,
 * and the next turn sends the summary in place of the covered messages.
 * The context meter frame answers beside it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { startWalkingDaemon } from "./walking-harness.js";

interface Preview {
  ok?: boolean;
  error?: string;
  previewId?: string;
  summary?: string;
  summarised?: number;
  kept?: number;
  tokensBefore?: number;
  tokensAfter?: number;
}

test("compact preview, apply, and the next turn rides on the summary", async () => {
  const daemon = await startWalkingDaemon([
    { chunks: [{ content: "## Goal\nShip the thing. The owner decided on tabs." }] },
    { chunks: [{ content: "Continuing from the summary." }] },
  ]);
  try {
    const session = "session-compact";
    daemon.seed("session", { id: session, title: "Long chat" });
    for (let i = 0; i < 7; i++) {
      daemon.seed("message", {
        session,
        text: `question ${String(i)} about the old topic ${"with plenty of detail ".repeat(6)}`,
      });
      daemon.seed("assistant", {
        session,
        text: `answer ${String(i)} about the old topic ${"with plenty of detail ".repeat(6)}`,
      });
    }

    const preview = await daemon.request<Preview>("compact", { session, action: "preview" });
    assert.equal(preview.ok, true, preview.error);
    assert.match(preview.summary ?? "", /Ship the thing/);
    assert.equal(preview.summarised, 6, "14 messages, last 8 kept whole");
    assert.equal(preview.kept, 8);
    assert.ok((preview.tokensBefore ?? 0) > (preview.tokensAfter ?? 0), "compaction shrinks the estimate");
    assert.equal(
      daemon.events().filter((event) => event.type === "compaction").length,
      0,
      "a preview changes nothing",
    );

    // The meter before applying: an estimate, and no catalog window for the
    // stub model, so no invented percentage.
    const meter = await daemon.request<{
      ok?: boolean;
      usedTokens?: number;
      windowTokens?: number | null;
      percent?: number | null;
      estimated?: boolean;
    }>("context_meter", { session });
    assert.equal(meter.ok, true);
    assert.ok((meter.usedTokens ?? 0) > 0);
    assert.equal(meter.windowTokens, null);
    assert.equal(meter.percent, null);
    assert.equal(meter.estimated, true);

    const applied = await daemon.request<{ ok?: boolean; covers?: number }>("compact", {
      session,
      action: "apply",
      previewId: preview.previewId,
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.covers, 6);
    const stored = daemon.events().filter((event) => event.type === "compaction");
    assert.equal(stored.length, 1);

    daemon.say("and now the next step?", session);
    await daemon.waitIdle("the turn after compaction");
    // The turn's own request (the distil call after it also reaches the stub).
    const turnRequest = daemon.stub.requests.find((request) =>
      JSON.stringify(request.body ?? "").includes("Earlier in this conversation"),
    );
    assert.ok(turnRequest !== undefined, "no turn request carried the condensed history");
    const turnBody = JSON.stringify(turnRequest.body ?? "");
    assert.match(turnBody, /Ship the thing/, "the summary rides in the request");
    assert.doesNotMatch(turnBody, /question 0 about/, "covered messages no longer ride");
    assert.match(turnBody, /question 6 about/, "the recent tail still rides whole");
    assert.match(turnBody, /and now the next step/);

    // Applying the same preview twice is refused; it was spent.
    const again = await daemon.request<{ ok?: boolean; error?: string }>("compact", {
      session,
      action: "apply",
      previewId: preview.previewId,
    });
    assert.equal(again.ok, false);
  } finally {
    await daemon.close();
  }
});

test("a short conversation refuses to compact, with the reason", async () => {
  const daemon = await startWalkingDaemon([]);
  try {
    const session = "session-short";
    daemon.seed("session", { id: session, title: "Short" });
    daemon.seed("message", { session, text: "hi" });
    daemon.seed("assistant", { session, text: "hello" });
    const preview = await daemon.request<Preview>("compact", { session, action: "preview" });
    assert.equal(preview.ok, false);
    assert.match(preview.error ?? "", /nothing to compact/);
  } finally {
    await daemon.close();
  }
});

test("C44: automatic condensing summarises the older stretch into the turn, once per boundary", async () => {
  const distil = { chunks: [{ content: "[]" }] };
  const daemon = await startWalkingDaemon([
    // The condense call comes first, then the turn, then the distil.
    { chunks: [{ content: "## Goal\nThe owner is building a harbor. Decided: tabs." }] },
    { chunks: [{ content: "Continuing with the harbor." }] },
    distil,
    { chunks: [{ content: "Still on the harbor." }] },
    distil,
  ]);
  try {
    const session = "session-condense";
    daemon.seed("session", { id: session, title: "Very long chat" });
    // 44 messages seeded; the new one makes 45, past the 40 window, so
    // the oldest 20 condense and the recent 25 ride whole.
    for (let i = 0; i < 22; i++) {
      daemon.seed("message", { session, text: `old question ${String(i)} about the harbor` });
      daemon.seed("assistant", { session, text: `old answer ${String(i)} about the harbor` });
    }

    daemon.say("where were we?", session);
    await daemon.waitIdle("the auto-condensed turn");

    const bodies = daemon.stub.requests.map((request) => JSON.stringify(request.body ?? ""));
    const summariseCalls = bodies.filter((body) => body.includes("Summarise the first part"));
    assert.equal(summariseCalls.length, 1, "the older stretch was summarised exactly once");
    assert.match(summariseCalls[0] ?? "", /old question 0/, "the summary was asked about the oldest messages");

    const turn = bodies.find((body) => body.includes("Earlier in this conversation (condensed)"));
    assert.ok(turn !== undefined, "the turn request carried the condensed digest");
    assert.match(turn, /building a harbor/, "the model's summary rides in the prompt");
    assert.doesNotMatch(turn, /old question 0 about/, "condensed messages no longer ride whole");
    assert.doesNotMatch(turn, /old answer 9 about/, "the whole older stretch left the request");
    assert.match(turn, /old question 21 about/, "the recent tail still rides whole");
    assert.match(turn, /where were we\?/);
    // Automatic condensing is not a manual compaction: nothing is stored.
    assert.equal(daemon.events().filter((event) => event.type === "compaction").length, 0);

    // The next turn sits on the same boundary: the digest is remembered,
    // not re-summarised (and not re-paid for).
    daemon.say("keep going", session);
    await daemon.waitIdle("the second auto-condensed turn");
    const after = daemon.stub.requests.map((request) => JSON.stringify(request.body ?? ""));
    assert.equal(
      after.filter((body) => body.includes("Summarise the first part")).length,
      1,
      "same boundary, same digest, no second summary call",
    );
    const secondTurn = after.find((body) => body.includes("keep going") && body.includes("Earlier in this conversation")) ?? "";
    assert.match(secondTurn, /building a harbor/, "the remembered digest still rides");
  } finally {
    await daemon.close();
  }
});
