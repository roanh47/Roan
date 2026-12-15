import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { test } from "node:test";

import { asToolDefs, assertMcpUrl, connectMcpServer, flattenMcpContent, parseRpcBody } from "./client.js";
import type { McpServerConfig } from "../chain/gates.js";

test("flatten turns MCP content blocks into one readable text", () => {
  assert.equal(flattenMcpContent([{ type: "text", text: "a" }, { type: "text", text: "b" }]), "a\nb");
  assert.equal(flattenMcpContent("bare string"), "bare string");
  assert.equal(flattenMcpContent([{ type: "image", data: "x" }]), "");
});

test("parseRpcBody answers plain JSON and SSE streams alike", () => {
  assert.deepEqual(parseRpcBody('{"result":{"tools":[]}}'), { ok: true, result: { tools: [] } });
  assert.equal(parseRpcBody('{"error":{"message":"no"}}').ok, false);
  const sse = 'event: message\r\ndata: {"result":{"ok":true}}\r\n\r\n';
  assert.deepEqual(parseRpcBody(sse), { ok: true, result: { ok: true } });
});

test("asToolDefs keeps named tools and drops broken ones", () => {
  const defs = asToolDefs({
    tools: [
      { name: "evidence_tool", description: "does something", inputSchema: { type: "object", properties: {} } },
      { description: "no name" },
      "not an object",
    ],
  });
  assert.equal(defs.length, 1);
  assert.equal(defs[0]?.name, "evidence_tool");
  assert.deepEqual(asToolDefs({}), []);
  assert.deepEqual(asToolDefs("none"), []);
});

test("a real http handshake lists tools and a call flattens its result", async () => {
  let calls = 0;
  let lastArgs: unknown = null;
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      const frame = JSON.parse(body);
      calls += 1;
      if (frame["method"] === "initialize") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: frame["id"], result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } }));
        return;
      }
      if (frame["method"] === "tools/list") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: frame["id"], result: { tools: [{ name: "hello", description: "says hello", inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } }] } })}\n\n`);
        return;
      }
      if (frame["method"] === "tools/call") {
        lastArgs = frame["params"];
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: frame["id"], result: { content: [{ type: "text", text: "hello back" }] } }));
        return;
      }
      response.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;

  try {
    const config: McpServerConfig = {
      id: "mock",
      label: "Mockserver",
      transport: "http",
      url: `http://127.0.0.1:${String(port)}/mcp`,
      enabled: true,
    };
    const connection = await connectMcpServer(config);
    assert.equal(connection.tools.length, 1);
    const tool = connection.tools[0];
    assert.ok(tool !== undefined);
    assert.equal(tool.name, "hello");
    assert.equal(await tool.run({ name: "Roan" }, { cwd: "." }), "hello back");
    assert.ok(calls >= 3);
    const params = lastArgs as { name?: string; arguments?: { name?: string } } | null;
    assert.equal(params?.name, "hello");
    assert.equal(params?.arguments?.name, "Roan");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("a server that refuses the handshake fails honestly", async () => {
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      const frame = JSON.parse(body);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: frame["id"], error: { code: -32000, message: "inner verboden" } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  try {
    await assert.rejects(
      connectMcpServer({ id: "x", label: "X", transport: "http", url: `http://127.0.0.1:${String(port)}/mcp`, enabled: true }),
      /handshake failed.*inner verboden/,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("resources and prompts surface as tools against a stub server", async () => {
  const seen: string[] = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      const frame = JSON.parse(body) as { id: number; method: string; params?: Record<string, unknown> };
      seen.push(frame.method);
      const answer = (result: unknown): void => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
      };
      switch (frame.method) {
        case "initialize":
          answer({ protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {}, prompts: {} } });
          return;
        case "tools/list":
          answer({ tools: [] });
          return;
        case "resources/list":
          answer({
            resources: [
              { uri: "notes://today", name: "Today", description: "today's notes", mimeType: "text/plain" },
              { name: "broken, no uri" },
            ],
          });
          return;
        case "resources/read":
          assert.equal(frame.params?.["uri"], "notes://today");
          answer({ contents: [{ uri: "notes://today", mimeType: "text/plain", text: "buy milk" }] });
          return;
        case "prompts/list":
          answer({
            prompts: [
              {
                name: "summarize",
                description: "summarize a topic",
                arguments: [{ name: "topic", required: true }, { name: "tone" }],
              },
            ],
          });
          return;
        case "prompts/get":
          assert.equal(frame.params?.["name"], "summarize");
          assert.deepEqual(frame.params?.["arguments"], { topic: "sync", tone: "short" });
          answer({
            description: "summarize a topic",
            messages: [{ role: "user", content: { type: "text", text: "Summarize sync, briefly." } }],
          });
          return;
        default:
          response.writeHead(404).end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  try {
    const connection = await connectMcpServer({
      id: "notes",
      label: "Notes Server",
      transport: "http",
      url: `http://127.0.0.1:${String(port)}/mcp`,
      enabled: true,
    });
    assert.deepEqual(connection.resources.map((resource) => resource.uri), ["notes://today"]);
    assert.deepEqual(connection.prompts.map((prompt) => prompt.name), ["summarize"]);
    const byName = new Map(connection.tools.map((tool) => [tool.name, tool]));
    assert.deepEqual(
      [...byName.keys()].sort(),
      [
        "mcp_notes_server_get_prompt",
        "mcp_notes_server_list_prompts",
        "mcp_notes_server_list_resources",
        "mcp_notes_server_read_resource",
      ],
    );
    const ctx = { cwd: "." };
    assert.match(await byName.get("mcp_notes_server_list_resources")?.run({}, ctx) ?? "", /notes:\/\/today/);
    assert.equal(
      await byName.get("mcp_notes_server_read_resource")?.run({ uri: "notes://today" }, ctx),
      "buy milk",
    );
    assert.match(
      await byName.get("mcp_notes_server_list_prompts")?.run({}, ctx) ?? "",
      /summarize\(topic, tone\?\)/,
    );
    assert.match(
      await byName.get("mcp_notes_server_get_prompt")?.run(
        { name: "summarize", arguments: { topic: "sync", tone: "short" } },
        ctx,
      ) ?? "",
      /user: Summarize sync, briefly\./,
    );
    await assert.rejects(
      byName.get("mcp_notes_server_read_resource")?.run({}, ctx) ?? Promise.resolve(""),
      /uri is required/,
    );
    assert.ok(seen.includes("resources/read") && seen.includes("prompts/get"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("a tools-only server gets no resource or prompt tools", async () => {
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      const frame = JSON.parse(body) as { id: number; method: string };
      const result =
        frame.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} } }
          : { tools: [{ name: "hello", inputSchema: { type: "object", properties: {} } }] };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  try {
    const connection = await connectMcpServer({
      id: "plain",
      label: "Plain",
      transport: "http",
      url: `http://127.0.0.1:${String(port)}/mcp`,
      enabled: true,
    });
    assert.deepEqual(connection.tools.map((tool) => tool.name), ["hello"]);
    assert.deepEqual(connection.resources, []);
    assert.deepEqual(connection.prompts, []);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("a sign-in token never rides plaintext http off this machine", () => {
  assert.throws(() => assertMcpUrl("http://example.com/mcp", true), /plain http/);
  assert.throws(() => assertMcpUrl("http://100.64.0.2/mcp", true), /plain http/);
  assert.equal(assertMcpUrl("http://127.0.0.1:8080/mcp", true), "http://127.0.0.1:8080/mcp");
  assert.equal(assertMcpUrl("http://example.com/mcp", false), "http://example.com/mcp");
  assert.equal(assertMcpUrl("https://example.com/mcp", true), "https://example.com/mcp");
  assert.throws(() => assertMcpUrl("https://user:pass@example.com/mcp", true), /credentials/);
  assert.throws(() => assertMcpUrl("file:///etc/passwd", false), /not supported/);
});

test("an MCP App tool fetches its ui:// document beside the text result", async () => {
  const seen: string[] = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      const frame = JSON.parse(body) as { id: number; method: string; params?: Record<string, unknown> };
      seen.push(frame.method);
      const answer = (result: unknown): void => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
      };
      switch (frame.method) {
        case "initialize": {
          const params = frame.params as { capabilities?: Record<string, unknown> } | undefined;
          assert.ok(
            JSON.stringify(params?.capabilities ?? {}).includes("io.modelcontextprotocol/ui"),
            "the host declares MCP Apps support at initialize",
          );
          answer({ protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {} } });
          return;
        }
        case "tools/list":
          answer({
            tools: [
              {
                name: "show_chart",
                title: "Chart",
                description: "shows a chart",
                inputSchema: { type: "object", properties: {} },
                _meta: { ui: { resourceUri: "ui://chart/app.html" } },
              },
              { name: "plain", inputSchema: { type: "object", properties: {} } },
            ],
          });
          return;
        case "tools/call":
          answer({ content: [{ type: "text", text: "chart data ready" }] });
          return;
        case "resources/list":
          answer({ resources: [{ uri: "ui://chart/app.html", name: "Chart", mimeType: "text/html;profile=mcp-app" }] });
          return;
        case "resources/read":
          assert.equal(frame.params?.["uri"], "ui://chart/app.html");
          answer({
            contents: [
              { uri: "ui://chart/app.html", mimeType: "text/html;profile=mcp-app", text: "<p>chart app</p>" },
            ],
          });
          return;
        default:
          response.writeHead(404).end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  try {
    const connection = await connectMcpServer({
      id: "charts",
      label: "Charts",
      transport: "http",
      url: `http://127.0.0.1:${String(port)}/mcp`,
      enabled: true,
    });
    assert.deepEqual(connection.apps, [
      { tool: "show_chart", resourceUri: "ui://chart/app.html", title: "Chart" },
    ]);
    const tool = connection.tools.find((entry) => entry.name === "show_chart");
    assert.ok(tool !== undefined);
    assert.equal(await tool.run({}, { cwd: "." }), "chart data ready", "the text result is untouched");
    const app = await tool.appFor?.({}, { cwd: "." });
    assert.deepEqual(app, { title: "Chart", resourceUri: "ui://chart/app.html", html: "<p>chart app</p>" });
    const plain = connection.tools.find((entry) => entry.name === "plain");
    assert.equal(plain?.appFor, undefined, "a plain tool grows no app hook");
    assert.ok(seen.includes("resources/read"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
