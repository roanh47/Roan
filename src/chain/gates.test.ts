import assert from "node:assert/strict";
import { test } from "node:test";

import { approvedToolsFromEvents, mcpServersFromEvents, toolRulesFromEvents } from "./gates.js";
import type { Event, EventType } from "../protocol/types.js";

function event(seq: number, type: EventType, data: unknown): Event {
  return { v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "n", ts: 0, type, data };
}

test("mcp servers fold newest config per id", () => {
  const events = [
    event(1, "mcp_server", { id: "evidence", label: "Evidence server", transport: "http", url: "http://127.0.0.1:9701/mcp" }),
    event(2, "mcp_server", { id: "second", transport: "stdio", command: "npx something", enabled: false }),
    event(3, "mcp_server", { id: "evidence", url: "http://127.0.0.1:9999/mcp", enabled: false }),
  ];
  const servers = mcpServersFromEvents(events);
  assert.equal(servers.length, 2);
  const evidenceServer = servers.find((server) => server.id === "evidence");
  assert.ok(evidenceServer !== undefined);
  assert.equal(evidenceServer.url, "http://127.0.0.1:9999/mcp");
  assert.equal(evidenceServer.enabled, false);
  assert.equal(evidenceServer.label, "Evidence server");
  const secondServer = servers.find((server) => server.id === "second");
  assert.ok(secondServer !== undefined);
  assert.equal(secondServer.transport, "stdio");
  assert.equal(secondServer.command, "npx something");
});

test("a removed server leaves the fold entirely", () => {
  const events = [
    event(1, "mcp_server", { id: "gone", label: "Gone", transport: "http", url: "http://127.0.0.1:1/mcp" }),
    event(2, "mcp_server", { id: "gone", removed: true }),
    event(3, "mcp_server", { id: "stays", transport: "http", url: "http://127.0.0.1:2/mcp" }),
  ];
  const servers = mcpServersFromEvents(events);
  assert.equal(servers.length, 1);
  assert.equal(servers[0]?.id, "stays");
});

test("malformed mcp events never enter the fold", () => {
  const events = [
    event(1, "mcp_server", "not an object"),
    event(2, "mcp_server", { label: "no id" }),
    event(3, "mcp_server", { id: " ", label: "space-id" }),
    event(4, "message", { text: "no server" }),
  ];
  assert.deepEqual(mcpServersFromEvents(events), []);
});

test("tool rules: newest wins, unmentioned tools stay default", () => {
  const events = [
    event(1, "tool_rule", { tool: "run_shell", enabled: false }),
    event(2, "tool_rule", { tool: "web_search", ask: true }),
    event(3, "tool_rule", { tool: "run_shell", enabled: true, ask: true }),
  ];
  const rules = toolRulesFromEvents(events);
  assert.deepEqual(rules.get("run_shell"), { enabled: true, ask: true });
  assert.deepEqual(rules.get("web_search"), { enabled: true, ask: true });
  assert.equal(rules.has("read_file"), false);
});

test("approvals: allow learns, reset forgets, deny answers nothing", () => {
  const events = [
    event(1, "tool_approval", { tool: "web_fetch", decision: "allow" }),
    event(2, "tool_approval", { tool: "web_fetch", decision: "deny" }),
    event(3, "tool_approval", { tool: "web_fetch", decision: "allow" }),
    event(4, "tool_approval", { tool: "web_fetch", decision: "reset" }),
    event(5, "tool_approval", { tool: "run_shell", decision: "allow" }),
    event(6, "tool_approval", { tool: "none" }),
  ];
  const approved = approvedToolsFromEvents(events);
  assert.equal(approved.has("web_fetch"), false);
  assert.equal(approved.has("run_shell"), true);
  assert.equal(approved.size, 1);
});
