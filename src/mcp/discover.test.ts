import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverMcpServers, serversFromJson, serversFromToml } from "./discover.js";

/**
 * The scanner reads other agents' MCP lists on this device. It must find
 * the shapes they actually write, offer each server once, and never carry
 * an env/header secret into what the app can import.
 */

describe("MCP auto-discovery", () => {
  it("reads mcpServers, servers and context_servers shapes", () => {
    const found = serversFromJson(
      {
        mcpServers: { files: { command: "npx", args: ["-y", "server-files", "/tmp/my dir"] } },
        servers: { docs: { url: "https://example.com/mcp" } },
        context_servers: { zed: { command: { path: "zed-mcp" } } },
      },
      "Test",
      "/tmp/config.json",
    );
    assert.equal(found.length, 2);
    assert.equal(found[0]?.command, 'npx -y server-files "/tmp/my dir"');
    assert.equal(found[1]?.url, "https://example.com/mcp");
  });

  it("drops env and headers, noting only that they existed", () => {
    const found = serversFromJson(
      {
        mcpServers: {
          secret: { command: "run", env: { TOKEN: "sk-never-copy-this" } },
          web: { serverUrl: "https://example.com/mcp", headers: { Authorization: "Bearer nope" } },
        },
      },
      "Test",
      "/tmp/config.json",
    );
    assert.equal(found.length, 2);
    assert.ok(found.every((server) => server.droppedSecrets));
    assert.ok(!JSON.stringify(found).includes("sk-never-copy-this"));
    assert.ok(!JSON.stringify(found).includes("Bearer nope"));
  });

  it("reads Claude Code per-project lists and Codex TOML", () => {
    const json = serversFromJson(
      { projects: { "/work": { mcpServers: { proj: { command: "proj-mcp" } } } } },
      "Claude Code",
      "/tmp/.claude.json",
    );
    assert.equal(json[0]?.label, "proj");
    const toml = serversFromToml(
      [
        "[mcp_servers.docs]",
        'url = "https://example.com/mcp"',
        "",
        "[mcp_servers.local]",
        'command = "local-mcp"',
        'args = ["--port", "9"]',
        "",
        "[other]",
        'command = "not-a-server"',
      ].join("\n"),
      "Codex",
      "/tmp/config.toml",
    );
    assert.equal(toml.length, 2);
    assert.equal(toml[1]?.command, "local-mcp --port 9");
  });

  it("scans a home folder, dedupes across agents and survives broken files", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "roan-mcp-discover-"));
    try {
      await fs.mkdir(path.join(home, ".cursor"), { recursive: true });
      await fs.writeFile(
        path.join(home, ".cursor", "mcp.json"),
        JSON.stringify({ mcpServers: { shared: { url: "https://example.com/mcp" } } }),
      );
      await fs.mkdir(path.join(home, ".gemini"), { recursive: true });
      await fs.writeFile(
        path.join(home, ".gemini", "settings.json"),
        JSON.stringify({ mcpServers: { again: { url: "https://example.com/mcp" } } }),
      );
      await fs.writeFile(path.join(home, ".claude.json"), "{not json");
      const found = await discoverMcpServers(home, null);
      assert.equal(found.length, 1);
      assert.equal(found[0]?.source, "Cursor");
      assert.equal(found[0]?.id, "shared");
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  });
});
