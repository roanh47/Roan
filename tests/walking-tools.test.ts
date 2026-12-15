/**
 * Walking tests for tools and frames (truth T37, T41, T52, T59, T61, T62,
 * T63, M26, M27, S45, S46): real socket frames into the real daemon, a stub
 * model, local stub servers for MCP and web. Nothing here calls a handler
 * directly, and nothing leaves this machine.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { setWebConfigSource } from "../src/web/config.js";
import { webRegistry } from "../src/web/runtime.js";
import { lastText, startWalkingDaemon, toolThenAnswer } from "./walking-harness.js";

const run = promisify(execFile);
/** The memory distil after every turn is one more model call; feed it "[]". */
const DISTIL = { chunks: [{ content: "[]" }] };
const answer = (text: string) => ({ chunks: [{ content: text }] });
const call = (name: string, args: Record<string, unknown>) => ({
  chunks: [{ id: `call-${name}`, name, arguments: JSON.stringify(args) }],
});

async function until(probe: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await probe())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test("T37 an MCP server saved by frame contributes its tool to a turn", async () => {
  const seen: string[] = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      const frame = JSON.parse(body) as Record<string, unknown>;
      const method = String(frame["method"]);
      seen.push(method);
      const reply = (result: unknown): void => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: frame["id"], result }));
      };
      if (method === "initialize") {
        reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
      } else if (method === "tools/list") {
        reply({
          tools: [
            {
              name: "hello",
              description: "says hello",
              inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
            },
          ],
        });
      } else if (method === "tools/call") {
        reply({ content: [{ type: "text", text: "hello back from mcp" }] });
      } else {
        response.writeHead(404).end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const daemon = await startWalkingDaemon([
    call("tool_search", { load: ["hello"] }),
    ...toolThenAnswer("hello", { name: "roan" }, "The MCP tool answered."),
    DISTIL,
  ]);
  try {
    const saved = await daemon.request<{ ok?: boolean; error?: string }>("mcp_server_save", {
      id: "stub",
      label: "Stub MCP",
      transport: "http",
      url: `http://127.0.0.1:${String(port)}/mcp`,
    });
    assert.equal(saved.ok, true, saved.error);
    // The dial is async; the tools screen is the honest signal it landed.
    await until(async () => {
      const state = await daemon.request<{ tools: { name: string; source: string }[] }>("tools_state");
      return state.tools.some((tool) => tool.name === "hello" && tool.source.startsWith("mcp:"));
    }, "the MCP tool to appear in tools_state");
    daemon.say("use the hello tool");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "The MCP tool answered.");
    const result = daemon
      .events()
      .find(
        (event) =>
          event.type === "tool_result" &&
          (event.data as { name?: unknown } | null)?.name === "hello",
      );
    assert.match(JSON.stringify(result?.data), /hello back from mcp/);
    assert.ok(seen.includes("tools/call"), "the MCP server saw the call");
    const removed = await daemon.request<{ ok?: boolean }>("mcp_server_delete", { id: "stub" });
    assert.equal(removed.ok, true);
  } finally {
    await daemon.close();
    server.close();
  }
});

test("T41 web_search and web_fetch run in a turn through the registry", async () => {
  webRegistry.register({
    name: "walking-fake",
    displayName: "Walking fake",
    supportsSearch: () => true,
    supportsExtract: () => true,
    isAvailable: () => true,
    search: async (query: string) => [
      { title: `Result for ${query}`, url: "https://example.test/page", snippet: "the snippet" },
    ],
    extract: async (url: string) => `page text from ${url}`,
  });
  setWebConfigSource(async () => ({ backend: "walking-fake" }));
  const daemon = await startWalkingDaemon([
    call("tool_search", { load: ["web_search", "web_fetch"] }),
    call("web_search", { query: "roan harness" }),
    call("web_fetch", { url: "https://example.test/page" }),
    answer("Searched and read."),
    DISTIL,
  ]);
  try {
    daemon.say("look it up");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Searched and read.");
    const results = daemon
      .events()
      .filter((event) => event.type === "tool_result")
      .map((event) => JSON.stringify(event.data))
      .join("\n");
    assert.match(results, /Result for roan harness/);
    assert.match(results, /page text from https:\/\/example\.test\/page/);
  } finally {
    await daemon.close();
    setWebConfigSource(async () => ({}));
  }
});

test("T52 git frames report status and commit only on the owner's word", async () => {
  const daemon = await startWalkingDaemon([]);
  try {
    const repo = daemon.paths.workspace;
    await run("git", ["init", "-q"], { cwd: repo });
    await run("git", ["config", "user.email", "walking@example.test"], { cwd: repo });
    await run("git", ["config", "user.name", "Walking"], { cwd: repo });
    await writeFile(join(repo, "note.txt"), "hello\n", "utf8");
    const status = await daemon.request<{ ok?: boolean; entries?: unknown[]; error?: string }>("git_status");
    assert.equal(status.ok, true, status.error);
    assert.ok((status.entries?.length ?? 0) >= 1, "the untracked file is reported");
    const empty = await daemon.request<{ ok?: boolean; error?: string }>("git_commit", { message: "  " });
    assert.equal(empty.ok, false);
    assert.match(empty.error ?? "", /needs a message/);
    const committed = await daemon.request<{ ok?: boolean; output?: string; error?: string }>("git_commit", {
      message: "walking commit",
    });
    assert.equal(committed.ok, true, committed.error);
    const after = await daemon.request<{ ok?: boolean; entries?: unknown[] }>("git_status");
    assert.equal(after.ok, true);
    assert.equal(after.entries?.length, 0, "clean after the commit");
    const log = await run("git", ["log", "--oneline"], { cwd: repo });
    assert.match(log.stdout, /walking commit/);
  } finally {
    await daemon.close();
  }
});

test("M27 provider frames save, list, pick and remove an account", async () => {
  const daemon = await startWalkingDaemon([]);
  try {
    const bad = await daemon.request<{ error?: string }>("provider_save", { label: "X", baseUrl: "ftp://x" });
    assert.match(bad.error ?? "", /http/);
    const saved = await daemon.request<{ ok?: boolean; id?: string }>("provider_save", {
      id: "walking-prov",
      label: "Walking provider",
      baseUrl: daemon.stub.baseUrl,
    });
    assert.equal(saved.ok, true);
    const listed = await daemon.request<{
      accounts: { id: string; label: string; keySet: boolean }[];
      presets: unknown[];
    }>("providers_list");
    assert.ok(listed.accounts.some((account) => account.id === "walking-prov" && !account.keySet));
    assert.ok(Array.isArray(listed.presets), "presets ride along");
    const picked = await daemon.request<{ ok?: boolean; provider?: string }>("provider_pick", {
      id: "walking-prov",
      model: "stub-model",
    });
    assert.equal(picked.ok, true);
    assert.equal(picked.provider, "walking-prov");
    const unknown = await daemon.request<{ error?: string }>("provider_pick", { id: "nope" });
    assert.match(unknown.error ?? "", /unknown provider/);
    const removed = await daemon.request<{ ok?: boolean }>("provider_remove", { id: "walking-prov" });
    assert.equal(removed.ok, true);
    const after = await daemon.request<{ accounts: { id: string }[] }>("providers_list");
    assert.ok(!after.accounts.some((account) => account.id === "walking-prov"));
  } finally {
    await daemon.close();
  }
});

test("M26 models_list asks the provider itself", async () => {
  const daemon = await startWalkingDaemon([]);
  try {
    await daemon.request("provider_save", {
      id: "walking-models",
      label: "Walking models",
      baseUrl: daemon.stub.baseUrl,
    });
    const reply = await daemon.request<{ models?: unknown; error?: string }>("models_list", {
      id: "walking-models",
    });
    // The stub provider serves chat completions; whether it lists models is
    // its business — the frame must answer with a list or an honest error,
    // never hang or crash.
    assert.ok(Array.isArray(reply.models) || typeof reply.error === "string", JSON.stringify(reply));
    const unknown = await daemon.request<{ error?: string }>("models_list", { id: "nope" });
    assert.match(unknown.error ?? "", /unknown provider/);
  } finally {
    await daemon.close();
  }
});

test("T59/T61 memory tool and skill frames work inside a turn", async () => {
  const daemon = await startWalkingDaemon([
    call("tool_search", { load: ["memory", "skill_view"] }),
    call("memory", { action: "add", target: "memory", text: "Roan likes walking tests" }),
    call("memory", { action: "list", target: "memory" }),
    call("skill_view", { name: "walking-skill" }),
    answer("Remembered and read."),
    DISTIL,
  ]);
  try {
    const saved = await daemon.request<{ ok?: boolean; error?: string }>("skill_save", {
      name: "walking-skill",
      description: "Use when walking",
      body: "Walk the route, then assert.",
    });
    assert.equal(saved.ok, true, saved.error);
    const listed = await daemon.request<{ skills: { name: string }[] }>("skills_list");
    assert.ok(listed.skills.some((skill) => skill.name === "walking-skill"));
    daemon.say("remember this and read the skill");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Remembered and read.");
    const results = daemon
      .events()
      .filter((event) => event.type === "tool_result")
      .map((event) => JSON.stringify(event.data))
      .join("\n");
    assert.match(results, /stored in memory/);
    assert.match(results, /Roan likes walking tests/);
    assert.match(results, /Walk the route, then assert/);
    const view = await daemon.request<{ ok?: boolean }>("memory_view");
    assert.equal(view.ok, true);
    const deleted = await daemon.request<{ ok?: boolean }>("skill_delete", { name: "walking-skill" });
    assert.equal(deleted.ok, true);
  } finally {
    await daemon.close();
  }
});

test("T62 delegate runs a Mini Roan and returns only its summary", async () => {
  const daemon = await startWalkingDaemon([
    call("delegate", { task: "summarise the workspace" }),
    answer("Mini summary: all quiet."),
    answer("The mini said: all quiet."),
    DISTIL,
  ]);
  try {
    daemon.say("delegate this");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "The mini said: all quiet.");
    const result = daemon.events().find((event) => event.type === "tool_result");
    assert.match(JSON.stringify(result?.data), /Mini summary: all quiet/);
  } finally {
    await daemon.close();
  }
});

test("T63 trusted hooks fire around a turn; untrusted hooks do not", async () => {
  const daemon = await startWalkingDaemon([
    ...toolThenAnswer("list_dir", { path: "." }, "Listed."),
    DISTIL,
    ...toolThenAnswer("list_dir", { path: "." }, "Listed again."),
    DISTIL,
  ]);
  try {
    await writeFile(
      join(daemon.paths.home, "hooks.json"),
      JSON.stringify({
        turn_start: ["printf 'start\\n' >> hook-marker.txt"],
        after_tool: ["printf 'tool\\n' >> hook-marker.txt"],
      }),
      "utf8",
    );
    // Untrusted: the synced file alone must not run anything on this device.
    daemon.say("list files");
    await daemon.waitIdle();
    await assert.rejects(readFile(join(daemon.paths.syncedWorkspace, "hook-marker.txt"), "utf8"));
    const status = await daemon.request<{ trusted?: boolean }>("hooks_status");
    assert.equal(status.trusted, false);
    const trusted = await daemon.request<{ ok?: boolean; trusted?: boolean }>("hooks_trust");
    assert.equal(trusted.ok, true);
    daemon.say("list files again");
    await daemon.waitIdle();
    const marker = await readFile(join(daemon.paths.syncedWorkspace, "hook-marker.txt"), "utf8");
    assert.match(marker, /start/);
    assert.match(marker, /tool/);
    const untrusted = await daemon.request<{ ok?: boolean; trusted?: boolean }>("hooks_untrust");
    assert.equal(untrusted.ok, true);
    assert.equal(untrusted.trusted, false);
  } finally {
    await daemon.close();
  }
});

test("S45/S46 cron frames persist jobs and jobs frames list background work", async () => {
  const daemon = await startWalkingDaemon([
    ...toolThenAnswer("process", { action: "start", command: "sleep 2" }, "Started."),
    DISTIL,
  ]);
  try {
    const invalid = await daemon.request<{ ok?: boolean; error?: string }>("cron_save", {
      jobs: [{ id: "morning", prompt: "summarise yesterday", schedule: "daily 07:30", enabled: true }],
    });
    assert.equal(invalid.ok, false, "a job without a title is refused, not silently dropped");
    assert.match(invalid.error ?? "", /title/);
    const saved = await daemon.request<{ ok?: boolean }>("cron_save", {
      jobs: [
        { id: "morning", title: "Morning", prompt: "summarise yesterday", schedule: "daily 07:30", enabled: true },
      ],
    });
    assert.equal(saved.ok, true);
    const listed = await daemon.request<{ jobs: { id: string; schedule: string }[] }>("cron_list");
    assert.deepEqual(
      listed.jobs.map((job) => [job.id, job.schedule]),
      [["morning", "daily 07:30"]],
    );
    daemon.say("start a background job");
    await daemon.waitIdle();
    const jobs = await daemon.request<{ ok?: boolean; jobs: { id: number; command: string; status: string }[] }>(
      "jobs_list",
    );
    assert.equal(jobs.ok, true);
    const job = jobs.jobs.find((entry) => entry.command === "sleep 2");
    assert.ok(job !== undefined, "the background job is listed");
    const stopped = await daemon.request<{ ok?: boolean }>("job_stop", { id: job.id });
    assert.equal(stopped.ok, true);
    const badStop = await daemon.request<{ ok?: boolean; error?: string }>("job_stop", { id: "x" });
    assert.equal(badStop.ok, false);
  } finally {
    await daemon.close();
  }
});
