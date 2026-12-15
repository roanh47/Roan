/**
 * Walking test for the GitHub tools token: set it by frame on one daemon,
 * the env event carries it, a second daemon adopts that event and its
 * `github_issues` tool calls a stubbed GitHub API with it, then removal
 * syncs as a tombstone. The token must never appear in a control frame or
 * a log line — only in the chain env, where rule 9 puts every sign-in.
 */
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { adoptEnvEvent } from "../src/daemon/env-sync.js";
import { lastText, startWalkingDaemon, toolThenAnswer } from "./walking-harness.js";

const TOKEN = "ghp-walking-secret-token";
const DISTIL = { chunks: [{ content: "[]" }] };

test("github token: frame -> env event -> second daemon -> github_issues -> remove", async () => {
  // A stub GitHub API: only api.github.com is intercepted, everything else
  // (the stub model on loopback) goes through the real fetch.
  const realFetch = globalThis.fetch;
  const authorizations: string[] = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://api.github.com/")) return realFetch(input, init);
    const headers = new Headers(init?.headers);
    authorizations.push(headers.get("authorization") ?? "");
    assert.match(url, /\/repos\/roanh47\/Roan\/issues/);
    return new Response(
      JSON.stringify([
        {
          number: 7,
          title: "Walking issue",
          state: "open",
          labels: [{ name: "test" }],
          html_url: "https://github.com/roanh47/Roan/issues/7",
          user: { login: "roan" },
          created_at: "2026-12-15T00:00:00Z",
          updated_at: "2026-12-15T00:00:00Z",
          body: null,
        },
      ]),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const first = await startWalkingDaemon([]);
  const second = await startWalkingDaemon([
    // Past the defer threshold the model loads the tool schema first.
    { chunks: [{ id: "call-tool_search", name: "tool_search", arguments: JSON.stringify({ load: ["github_issues"] }) }] },
    ...toolThenAnswer(
      "github_issues",
      { repo: "roanh47/Roan" },
      "One open issue: Walking issue.",
    ),
    DISTIL,
  ]);
  try {
    const before = await first.request<{ ok?: boolean; github?: { signedIn: boolean } }>(
      "github_token_status",
    );
    assert.equal(before.github?.signedIn, false);

    const set = await first.request<{ ok?: boolean; error?: string; github?: { signedIn: boolean } }>(
      "github_token_set",
      { token: TOKEN },
    );
    assert.equal(set.ok, true, set.error);
    assert.equal(set.github?.signedIn, true);
    assert.ok(!JSON.stringify(set).includes(TOKEN), "the reply never echoes the token");
    if (process.platform !== "win32") {
      assert.equal((await stat(join(first.paths.home, "github.json"))).mode & 0o777, 0o600);
    }

    // Published immediately: the env event is already in the chain.
    const envEvent = await first.waitEvent((event) => event.type === "env", "the env event");
    const snapshot = (envEvent.data as { snapshot?: { entries?: { path: string; content: string }[] } })
      .snapshot;
    const githubEntry = snapshot?.entries?.find((entry) => entry.path === "github.json");
    assert.ok(githubEntry?.content.includes(TOKEN), "the chain env carries the token (rule 9)");

    // The second daemon adopts that event, as replication would hand it over.
    const applied = await adoptEnvEvent(envEvent, second.paths.home);
    assert.equal(applied, true);
    const adopted = JSON.parse(await readFile(join(second.paths.home, "github.json"), "utf8")) as {
      token?: unknown;
    };
    assert.equal(adopted.token, TOKEN);
    const secondStatus = await second.request<{ github?: { signedIn: boolean } }>(
      "github_token_status",
    );
    assert.equal(secondStatus.github?.signedIn, true);

    // Its github_issues tool uses the adopted token against the stub.
    second.say("list the open issues of roanh47/Roan");
    await second.waitIdle();
    assert.equal(lastText(second.events(), "assistant"), "One open issue: Walking issue.");
    assert.deepEqual(authorizations, [`Bearer ${TOKEN}`]);
    const toolResult = second
      .events()
      .find(
        (event) =>
          event.type === "tool_result" &&
          (event.data as { name?: unknown } | null)?.name === "github_issues",
      );
    assert.match(JSON.stringify(toolResult?.data), /Walking issue/);

    // Removal syncs as a tombstone the second daemon adopts too.
    const removed = await first.request<{ ok?: boolean; github?: { signedIn: boolean } }>(
      "github_token_remove",
    );
    assert.equal(removed.ok, true);
    assert.equal(removed.github?.signedIn, false);
    const removeEvent = await first.waitEvent((event) => {
      if (event.type !== "env") return false;
      const entries = (event.data as { snapshot?: { entries?: { path: string; content: string }[] } })
        .snapshot?.entries;
      const entry = entries?.find((candidate) => candidate.path === "github.json");
      return entry !== undefined && entry.content.includes('"token": null');
    }, "the removal env event");
    assert.equal(await adoptEnvEvent(removeEvent, second.paths.home), true);
    const afterRemove = await second.request<{ github?: { signedIn: boolean } }>(
      "github_token_status",
    );
    assert.equal(afterRemove.github?.signedIn, false, "the removal reached the second daemon");

    // The token never crossed the control socket or a log line on either side.
    for (const daemon of [first, second]) {
      assert.ok(!JSON.stringify(daemon.frames).includes(TOKEN), "no frame carries the token");
      assert.ok(!daemon.logs.join("\n").includes(TOKEN), "no log line carries the token");
    }
  } finally {
    globalThis.fetch = realFetch;
    await first.close();
    await second.close();
  }
});
