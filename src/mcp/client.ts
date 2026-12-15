import { spawn } from "node:child_process";
import type { McpServerConfig } from "../chain/gates.js";
import type { Tool } from "../types.js";
import { mcpSurface, type McpPrompt, type McpResource } from "./resources.js";
import { appHtmlOf, appRefOf, type McpAppRef } from "./apps.js";

/**
 * A minimal, real MCP client. It speaks the wire protocol — JSON-RPC 2.0 over
 * POST for http servers, line-delimited JSON over stdio for local ones — and
 * turns `tools/list` into the same Tool shape the builtin loop already runs.
 *
 * Scope: initialize, tools/list, tools/call, plus resources/list|read and
 * prompts/list|get surfaced as tools (see resources.ts) for servers that
 * declare those capabilities, and MCP Apps (see apps.ts): a tool with a
 * `ui://` resource returns its HTML beside the text for the owner.
 */

const PROTOCOL_VERSION = "2025-06-18";
const CALL_TIMEOUT_MS = 20_000;
/** One RPC answer may not buffer without bound in daemon memory. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * Where a sign-in token may be sent. The server URL is synced config, so
 * a token must never ride plaintext http to a non-loopback host, and a
 * URL with embedded credentials is refused outright. Tokenless http
 * stays allowed: local MCP servers are commonly plain http, and with
 * no token there is no secret to leak (the config is the owner's).
 */
export function assertMcpUrl(raw: string, hasToken: boolean): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`MCP server url is not a valid URL: ${raw}`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("MCP server url must not carry credentials");
  }
  const host = url.hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  const loopback = host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
  if (url.protocol === "https:") return url.toString();
  if (url.protocol === "http:" && (!hasToken || loopback)) return url.toString();
  if (url.protocol === "http:") {
    throw new Error(
      "refusing to send the MCP sign-in token over plain http to a non-loopback host; use https",
    );
  }
  throw new Error(`MCP server url scheme ${url.protocol} is not supported`);
}

/** JSON-RPC body for one request; the id is per-connection. */
function rpc(id: number, method: string, params?: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
}

/** The answer of one JSON-RPC call, or the server's error text. */
export interface RpcAnswer {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

/** Pulls one JSON value out of an SSE stream body, or parses plain JSON. */
export function parseRpcBody(body: string): RpcAnswer {
  const trimmed = body.trim();
  if (trimmed.startsWith("{")) return asAnswer(JSON.parse(trimmed));
  // text/event-stream: the last data: line that parses wins.
  let last: RpcAnswer = { ok: false, error: "empty answer" };
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    try {
      last = asAnswer(JSON.parse(line.slice(5).trim()));
    } catch {
      /* keep the previous data line */
    }
  }
  return last;
}

function asAnswer(value: unknown): RpcAnswer {
  if (typeof value !== "object" || value === null) return { ok: false, error: "not an object" };
  const record = value as Record<string, unknown>;
  if (typeof record["error"] === "object" && record["error"] !== null) {
    const detail = record["error"] as Record<string, unknown>;
    return { ok: false, error: stringOr(detail["message"], "server error") };
  }
  if (record["result"] === undefined) return { ok: false, error: "no result" };
  return { ok: true, result: record["result"] };
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

/** MCP tool content is blocks; the agent reads text, so the blocks flatten. */
export function flattenMcpContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return JSON.stringify(content ?? null);
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === "string") {
      parts.push(block);
      continue;
    }
    if (typeof block === "object" && block !== null) {
      const record = block as Record<string, unknown>;
      if (record["type"] === "text" && typeof record["text"] === "string") parts.push(record["text"]);
      else if (typeof record["content"] === "string") parts.push(record["content"]);
    }
  }
  return parts.join("\n");
}

/** What one HTTP connection remembers between calls. */
interface HttpLink {
  /** The owner's sign-in for this server, sent as a bearer token; never logged. */
  readonly token: string | null;
  /** The session the server opened at `initialize`, echoed on later calls. */
  session: string | null;
}

/** The request headers for one call: the token and the session when there is one. */
export function mcpHeaders(link: { readonly token: string | null; readonly session: string | null }): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(link.token !== null && link.token.length > 0 ? { authorization: `Bearer ${link.token}` } : {}),
    ...(link.session !== null ? { "mcp-session-id": link.session } : {}),
  };
}

async function httpRpc(url: string, body: string, link: HttpLink): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
  try {
    const response = await fetch(assertMcpUrl(url, link.token !== null && link.token.length > 0), {
      method: "POST",
      headers: mcpHeaders(link),
      body,
      signal: controller.signal,
      // A redirect would re-POST the call (and, same-origin, the token)
      // to a place the config never named.
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error("the MCP server answered with a redirect, which is not followed");
    }
    const opened = response.headers.get("mcp-session-id");
    if (opened !== null && opened.length > 0) link.session = opened;
    // A refused sign-in must read as that, not as "no answer".
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        link.token === null
          ? "this server needs you to sign in: add its token on Settings → Connections"
          : "the server refused the token; check it on Settings → Connections",
      );
    }
    if (response.body === null) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let seen = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      seen += value.byteLength;
      if (seen > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("the MCP server answer is too large");
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    clearTimeout(timer);
  }
}

/** One live MCP connection: the tools it offers and how to call them. */
export interface McpConnection {
  readonly server: McpServerConfig;
  readonly tools: readonly Tool[];
  /** Resources the server declared at connect time (empty when none). */
  readonly resources: readonly McpResource[];
  /** Prompt templates the server declared at connect time. */
  readonly prompts: readonly McpPrompt[];
  /** Interactive apps the server's tools point at (MCP Apps, T38). */
  readonly apps: readonly (McpAppRef & { readonly tool: string })[];
}

export async function connectMcpServer(server: McpServerConfig, token: string | null = null): Promise<McpConnection> {
  const link: HttpLink = { token, session: null };
  const sender =
    server.transport === "http" && server.url !== undefined
      ? async (body: string) => httpRpc(server.url as string, body, link)
      : server.transport === "stdio" && server.command !== undefined
        ? await stdioSender(server.command)
        : null;
  if (sender === null) throw new Error(`${server.label}: no valid address or command`);

  let nextId = 0;
  const call = async (method: string, params?: unknown): Promise<unknown> => {
    nextId += 1;
    const answer = parseRpcBody(await sender(rpc(nextId, method, params)));
    if (!answer.ok) throw new Error(answer.error ?? `${method} failed`);
    return answer.result;
  };

  let initResult: unknown;
  try {
    initResult = await call("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {
        // MCP Apps: this host renders ui:// HTML resources sandboxed.
        extensions: {
          "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
        },
      },
      clientInfo: { name: "roan", version: "0.0.21" },
    });
  } catch (error) {
    throw new Error(`${server.label}: handshake failed — ${error instanceof Error ? error.message : String(error)}`);
  }
  let listResult: unknown;
  try {
    listResult = await call("tools/list", {});
  } catch (error) {
    throw new Error(`${server.label}: tools/list failed — ${error instanceof Error ? error.message : String(error)}`);
  }

  const definitions = asToolDefs(listResult);
  const tools: Tool[] = definitions.map((definition) => ({
    name: definition.name,
    description: stringOr(definition.description, `${server.label}: ${definition.name}`),
    parameters:
      typeof definition.inputSchema === "object" && definition.inputSchema !== null
        ? (definition.inputSchema as Tool["parameters"])
        : { type: "object", properties: {} },
    async run(args) {
      const result = await call("tools/call", { name: definition.name, arguments: args });
      const record = typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
      if (record["isError"] === true) throw new Error(flattenMcpContent(record["content"]));
      return flattenMcpContent(record["content"]) || "(empty result)";
    },
    ...(definition.app === undefined
      ? {}
      : {
          // MCP Apps: fetch the ui:// document this tool points at.
          // The agent shows it to the owner sandboxed; a broken app
          // returns null and the text result stands alone.
          async appFor() {
            const app = definition.app;
            if (app === undefined) return null;
            const read = await call("resources/read", { uri: app.resourceUri });
            const html = appHtmlOf(read, app.resourceUri);
            return html === null ? null : { title: app.title, resourceUri: app.resourceUri, html };
          },
        }),
  }));
  const capabilities =
    typeof initResult === "object" && initResult !== null
      ? (initResult as Record<string, unknown>)["capabilities"]
      : undefined;
  const surface = await mcpSurface(server, capabilities, call);
  return {
    server,
    tools: [...tools, ...surface.tools],
    resources: surface.resources,
    prompts: surface.prompts,
    apps: definitions.flatMap((definition) =>
      definition.app === undefined ? [] : [{ tool: definition.name, ...definition.app }],
    ),
  };
}

/** A tool definition as the server told it: name, description, inputSchema. */
export interface McpToolDef {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  /** The MCP App this tool renders for the owner, when it declares one. */
  readonly app?: McpAppRef;
}

export function asToolDefs(result: unknown): McpToolDef[] {
  if (typeof result !== "object" || result === null) return [];
  const tools = (result as Record<string, unknown>)["tools"];
  if (!Array.isArray(tools)) return [];
  const defs: McpToolDef[] = [];
  for (const tool of tools) {
    if (typeof tool !== "object" || tool === null) continue;
    const record = tool as Record<string, unknown>;
    if (typeof record["name"] !== "string" || record["name"].length === 0) continue;
    const app = appRefOf(record);
    defs.push({
      name: record["name"],
      ...(typeof record["description"] === "string" ? { description: record["description"] } : {}),
      ...( "inputSchema" in record ? { inputSchema: record["inputSchema"] } : {}),
      ...(app !== null ? { app } : {}),
    });
  }
  return defs;
}

/** stdio: one long-lived child; every send writes a line and waits for one. */
async function stdioSender(command: string): Promise<(body: string) => Promise<string>> {
  const child = spawn(command, { shell: "/bin/bash", stdio: ["pipe", "pipe", "ignore"] });
  let buffer = "";
  let waiter: ((line: string) => void) | null = null;
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    if (buffer.length > MAX_RESPONSE_BYTES) {
      // A server that never ends its line may not grow this without bound.
      buffer = "";
      child.kill("SIGKILL");
    }
    const newline = buffer.indexOf("\n");
    if (newline >= 0 && waiter !== null) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const resolve = waiter;
      waiter = null;
      resolve(line);
    }
  });
  const exited = new Promise<never>((_, reject) => {
    child.on("exit", (code) => reject(new Error(`stdio server exited (exit ${String(code)})`)));
  });
  return async (body: string) => {
    child.stdin.write(`${body}\n`);
    const line = await new Promise<string>((resolve) => {
      waiter = resolve;
      setTimeout(() => {
        if (waiter === resolve) {
          waiter = null;
          resolve("");
        }
      }, CALL_TIMEOUT_MS);
    });
    if (line.length === 0) throw new Error("stdio server did not answer in time");
    return await Promise.race([Promise.resolve(line), exited]);
  };
}
