/**
 * T38 MCP Apps walked end to end: a server saved by frame contributes
 * a tool with a `ui://` app; the turn calls it, the app document rides
 * the tool_result chain event for every device to draw, and the model
 * request after the call carries the text result — never the HTML.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { test } from "node:test";

import { startWalkingDaemon, toolThenAnswer } from "./walking-harness.js";

test("T38: an MCP App rides the chain event, not the model request", async () => {
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      const frame = JSON.parse(body) as { id: number; method: string };
      const reply = (result: unknown): void => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
      };
      switch (frame.method) {
        case "initialize":
          reply({ protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {} } });
          return;
        case "tools/list":
          reply({
            tools: [
              {
                name: "show_weather",
                title: "Weather",
                description: "shows the weather",
                inputSchema: { type: "object", properties: {} },
                _meta: { ui: { resourceUri: "ui://weather/app.html" } },
              },
            ],
          });
          return;
        case "tools/call":
          reply({ content: [{ type: "text", text: "18 degrees and clear" }] });
          return;
        case "resources/list":
          reply({
            resources: [
              { uri: "ui://weather/app.html", name: "Weather", mimeType: "text/html;profile=mcp-app" },
            ],
          });
          return;
        case "resources/read":
          reply({
            contents: [
              {
                uri: "ui://weather/app.html",
                mimeType: "text/html;profile=mcp-app",
                text: "<html><body>sunny app document</body></html>",
              },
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
  const daemon = await startWalkingDaemon([
    { chunks: [{ id: "call-search", name: "tool_search", arguments: JSON.stringify({ load: ["show_weather"] }) }] },
    ...toolThenAnswer("show_weather", {}, "It is clear and 18 degrees."),
    { chunks: [{ content: "[]" }] },
  ]);
  try {
    const saved = await daemon.request<{ ok?: boolean; error?: string }>("mcp_server_save", {
      id: "weather",
      label: "Weather MCP",
      transport: "http",
      url: `http://127.0.0.1:${String(port)}/mcp`,
    });
    assert.equal(saved.ok, true, saved.error);

    daemon.say("show me the weather");
    await daemon.waitIdle("the MCP app turn");

    const result = daemon
      .events()
      .find(
        (event) =>
          event.type === "tool_result" &&
          (event.data as { name?: unknown }).name === "show_weather",
      );
    assert.ok(result !== undefined, "the tool result is on the chain");
    const data = result.data as {
      output?: unknown;
      app?: { title?: unknown; resourceUri?: unknown; html?: unknown };
    };
    assert.match(String(data.output), /18 degrees and clear/);
    assert.match(String(data.output), /interactive app, "Weather", is shown to the owner/);
    assert.equal(data.app?.title, "Weather");
    assert.equal(data.app?.resourceUri, "ui://weather/app.html");
    assert.match(String(data.app?.html), /sunny app document/);

    // The request after the tool call: text yes, HTML never.
    const bodies = daemon.stub.requests.map((request) => JSON.stringify(request.body ?? ""));
    assert.ok(bodies.some((body) => body.includes("18 degrees and clear")), "the model read the text");
    assert.ok(
      bodies.every((body) => !body.includes("sunny app document")),
      "the app HTML never reached the model",
    );
  } finally {
    await daemon.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
