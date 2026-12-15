import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMcpConfig, validateMcpConfig } from "./mcp-config.js";

test("stdio and http servers summarise without leaking env or headers", () => {
  const report = parseMcpConfig(
    JSON.stringify({
      servers: {
        files: { command: "npx", args: ["-y", "server-files"], env: { TOKEN: "secret" } },
        remote: { url: "https://example.com/mcp", headers: { Authorization: "Bearer secret" } },
      },
    }),
  );
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.servers, [
    { name: "files", transport: "stdio", target: "npx -y server-files" },
    { name: "remote", transport: "http", target: "https://example.com/mcp" },
  ]);
  assert.equal(JSON.stringify(report).includes("secret"), false);
});

test("bad entries produce named errors, good ones still list", () => {
  const report = validateMcpConfig({
    servers: {
      ok: { command: "true" },
      both: { command: "x", url: "https://example.com" },
      neither: {},
      badUrl: { url: "not a url" },
      ftp: { url: "ftp://example.com" },
      badArgs: { command: "x", args: [1] },
      badEnv: { command: "x", env: { A: 1 } },
    },
  });
  assert.deepEqual(report.servers.map((s) => s.name), ["ok"]);
  assert.equal(report.errors.length, 6);
  assert.match(report.errors.join("\n"), /"both" has both/);
  assert.match(report.errors.join("\n"), /"neither" needs/);
});

test("syntax errors and wrong shapes are one clear error", () => {
  assert.match(parseMcpConfig("{nope").errors[0] ?? "", /not valid JSON/);
  assert.deepEqual(validateMcpConfig([]).errors, ["mcp.json must be a JSON object"]);
  assert.deepEqual(validateMcpConfig({}).errors, []);
  assert.match(validateMcpConfig({ servers: [] }).errors[0] ?? "", /"servers" must be an object/);
});
