/**
 * S46 walked end to end: a job saved through the app's frame fires on a
 * scheduler tick into a real turn — claim event, titled conversation,
 * the prompt in the model request, the answer on the chain — and does
 * not fire again on the next tick. A past one-shot catches up once and
 * switches itself off in the list the panel reads.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { startWalkingDaemon } from "./walking-harness.js";

test("S46: a due cron job fires a real turn through the full daemon", async () => {
  const distil = { chunks: [{ content: "[]" }] };
  const daemon = await startWalkingDaemon([
    { chunks: [{ content: "Yesterday, in short: shipped." }] },
    distil,
    { chunks: [{ content: "Checked in." }] },
    distil,
  ]);
  try {
    const saved = await daemon.request<{ ok?: boolean }>("cron_save", {
      jobs: [
        {
          id: "morning",
          title: "Morning",
          prompt: "summarise yesterday for me",
          schedule: "every 30m",
          enabled: true,
        },
        {
          id: "flight",
          title: "Flight",
          prompt: "check in for the flight",
          schedule: "once 2020-01-01 07:30",
          enabled: true,
        },
      ],
    });
    assert.equal(saved.ok, true);

    await daemon.tickCron();
    await daemon.waitIdle("the cron turns");

    const events = daemon.events();
    const claims = events.filter((event) => event.type === "cron_job");
    assert.equal(claims.length, 2, "both due jobs claimed their firing on the chain");
    assert.deepEqual(
      claims.map((event) => (event.data as { jobId?: unknown }).jobId).sort(),
      ["flight", "morning"],
    );

    const bodies = daemon.stub.requests.map((request) => JSON.stringify(request.body ?? ""));
    assert.ok(
      bodies.some((body) => body.includes("summarise yesterday for me")),
      "the morning prompt reached the model",
    );
    assert.ok(
      bodies.some((body) => body.includes("check in for the flight")),
      "the one-shot prompt reached the model",
    );

    const answers = events
      .filter((event) => event.type === "assistant")
      .map((event) => (event.data as { text?: unknown }).text);
    assert.ok(answers.includes("Yesterday, in short: shipped."), "the morning answer is on the chain");
    assert.ok(answers.includes("Checked in."), "the one-shot answer is on the chain");

    // Each job got its titled conversation.
    const titles = events
      .filter((event) => event.type === "session")
      .map((event) => (event.data as { title?: unknown }).title);
    assert.ok(titles.includes("Morning"), `titled conversations: ${JSON.stringify(titles)}`);
    assert.ok(titles.includes("Flight"), `titled conversations: ${JSON.stringify(titles)}`);

    // The one-shot switched itself off where the panel reads it; the
    // recurring job stays on.
    const listed = await daemon.request<{ jobs: { id: string; enabled?: boolean }[] }>("cron_list");
    assert.equal(listed.jobs.find((job) => job.id === "flight")?.enabled, false);
    assert.equal(listed.jobs.find((job) => job.id === "morning")?.enabled, true);

    // A second tick fires nothing: the claim folds into last-run, and
    // the one-shot is off.
    const requestsBefore = daemon.stub.requests.length;
    await daemon.tickCron();
    await daemon.waitIdle("after the second tick");
    assert.equal(daemon.events().filter((event) => event.type === "cron_job").length, 2, "no refiring");
    assert.equal(daemon.stub.requests.length, requestsBefore, "no second turn reached the model");
  } finally {
    await daemon.close();
  }
});
