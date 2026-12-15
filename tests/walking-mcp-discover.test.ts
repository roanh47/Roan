import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startWalkingDaemon } from "./walking-harness.js";

/**
 * Route-level: mcp_discover over the real control socket finds another
 * agent's server on this device, marks what the chain already has, and
 * never lets that file's token reach the app.
 */
describe("walking: MCP auto-discovery", () => {
  it("offers a Cursor server, imports it, then marks it configured", async () => {
    const home = await mkdtemp(join(tmpdir(), "roan-mcp-home-"));
    const previousHome = process.env["HOME"];
    process.env["HOME"] = home;
    const daemon = await startWalkingDaemon([]);
    try {
      await mkdir(join(home, ".cursor"), { recursive: true });
      await writeFile(
        join(home, ".cursor", "mcp.json"),
        JSON.stringify({
          mcpServers: {
            docs: { url: "https://example.com/mcp", headers: { Authorization: "Bearer secret-token" } },
          },
        }),
        "utf8",
      );
      const first = await daemon.request<{ ok?: boolean; servers?: Record<string, unknown>[] }>("mcp_discover");
      assert.equal(first.ok, true);
      assert.equal(first.servers?.length, 1);
      assert.equal(first.servers?.[0]?.["source"], "Cursor");
      assert.equal(first.servers?.[0]?.["alreadyConfigured"], false);
      assert.equal(first.servers?.[0]?.["droppedSecrets"], true);
      assert.ok(!JSON.stringify(first).includes("secret-token"));

      const saved = await daemon.request<{ ok?: boolean }>("mcp_server_save", {
        id: "docs",
        label: "docs",
        transport: "http",
        url: "https://example.com/mcp",
        enabled: true,
      });
      assert.equal(saved.ok, true);
      const second = await daemon.request<{ servers?: Record<string, unknown>[] }>("mcp_discover");
      assert.equal(second.servers?.[0]?.["alreadyConfigured"], true);
    } finally {
      await daemon.close();
      if (previousHome === undefined) delete process.env["HOME"];
      else process.env["HOME"] = previousHome;
      await rm(home, { recursive: true, force: true });
    }
  });
});
