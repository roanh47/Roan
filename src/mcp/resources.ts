import type { Tool } from "../types.js";

/**
 * MCP resources and prompts, surfaced as tools.
 *
 * A server's resources (files/data it exposes by URI) and prompts (named
 * templates with arguments) become four ordinary tools per server —
 * list/read resources, list/get prompts — so they pass the same guard, tool
 * rules and deferred-schema path as every other tool instead of growing a
 * second surface. Names are prefixed with the server slug so two servers
 * never collide. Only the halves the server declared in its initialize
 * capabilities are offered.
 */

export interface McpResource {
  readonly uri: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType?: string;
}

export interface McpPromptArgument {
  readonly name: string;
  readonly description?: string;
  readonly required?: boolean;
}

export interface McpPrompt {
  readonly name: string;
  readonly description?: string;
  readonly arguments: readonly McpPromptArgument[];
}

/** One JSON-RPC call against a connected server; throws with the server's error. */
export type McpCall = (method: string, params?: unknown) => Promise<unknown>;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function asResources(result: unknown): McpResource[] {
  const list = asRecord(result)["resources"];
  if (!Array.isArray(list)) return [];
  const resources: McpResource[] = [];
  for (const item of list) {
    const record = asRecord(item);
    const uri = stringField(record, "uri");
    if (uri === undefined) continue;
    resources.push({
      uri,
      name: stringField(record, "name") ?? uri,
      ...(stringField(record, "description") !== undefined
        ? { description: stringField(record, "description") }
        : {}),
      ...(stringField(record, "mimeType") !== undefined ? { mimeType: stringField(record, "mimeType") } : {}),
    });
  }
  return resources;
}

export function asPrompts(result: unknown): McpPrompt[] {
  const list = asRecord(result)["prompts"];
  if (!Array.isArray(list)) return [];
  const prompts: McpPrompt[] = [];
  for (const item of list) {
    const record = asRecord(item);
    const name = stringField(record, "name");
    if (name === undefined) continue;
    const args: McpPromptArgument[] = [];
    if (Array.isArray(record["arguments"])) {
      for (const arg of record["arguments"]) {
        const argRecord = asRecord(arg);
        const argName = stringField(argRecord, "name");
        if (argName === undefined) continue;
        args.push({
          name: argName,
          ...(stringField(argRecord, "description") !== undefined
            ? { description: stringField(argRecord, "description") }
            : {}),
          ...(argRecord["required"] === true ? { required: true } : {}),
        });
      }
    }
    prompts.push({
      name,
      ...(stringField(record, "description") !== undefined
        ? { description: stringField(record, "description") }
        : {}),
      arguments: args,
    });
  }
  return prompts;
}

/** `resources/read` contents flattened; binary blobs are named, not dumped. */
export function flattenResourceContents(result: unknown): string {
  const contents = asRecord(result)["contents"];
  if (!Array.isArray(contents) || contents.length === 0) return "(empty resource)";
  const parts: string[] = [];
  for (const item of contents) {
    const record = asRecord(item);
    const uri = stringField(record, "uri") ?? "resource";
    if (typeof record["text"] === "string") {
      parts.push(record["text"]);
    } else if (typeof record["blob"] === "string") {
      const mime = stringField(record, "mimeType") ?? "binary";
      parts.push(`[${uri}: ${mime} blob, ${String(record["blob"].length)} base64 chars, not shown]`);
    }
  }
  return parts.length > 0 ? parts.join("\n") : "(empty resource)";
}

/** `prompts/get` messages flattened with their roles. */
export function flattenPromptMessages(result: unknown): string {
  const record = asRecord(result);
  const messages = record["messages"];
  const parts: string[] = [];
  const description = stringField(record, "description");
  if (description !== undefined) parts.push(description);
  if (Array.isArray(messages)) {
    for (const item of messages) {
      const message = asRecord(item);
      const role = stringField(message, "role") ?? "user";
      const content = message["content"];
      let text = "";
      if (typeof content === "string") text = content;
      else if (Array.isArray(content)) {
        text = content
          .map((block) => {
            const blockRecord = asRecord(block);
            return typeof blockRecord["text"] === "string" ? blockRecord["text"] : "";
          })
          .filter((line) => line.length > 0)
          .join("\n");
      } else {
        const contentRecord = asRecord(content);
        if (typeof contentRecord["text"] === "string") text = contentRecord["text"];
        else if (contentRecord["type"] === "resource") {
          text = flattenResourceContents({ contents: [contentRecord["resource"]] });
        }
      }
      if (text.length > 0) parts.push(`${role}: ${text}`);
    }
  }
  return parts.length > 0 ? parts.join("\n\n") : "(empty prompt)";
}

/** A function-name-safe slug for one server: `mcp_<slug>_…`. */
export function mcpToolPrefix(label: string, id: string): string {
  const slug = (label.trim().length > 0 ? label : id)
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return `mcp_${slug.length > 0 ? slug : "server"}`;
}

export interface McpSurface {
  readonly resources: readonly McpResource[];
  readonly prompts: readonly McpPrompt[];
  readonly tools: readonly Tool[];
}

/**
 * Lists what the server declared and builds the tools for it. A list that
 * fails despite the capability is an empty half, not a failed connection:
 * the server's tools keep working.
 */
export async function mcpSurface(
  server: { readonly id: string; readonly label: string },
  capabilities: unknown,
  call: McpCall,
): Promise<McpSurface> {
  const caps = asRecord(capabilities);
  const prefix = mcpToolPrefix(server.label, server.id);
  const tools: Tool[] = [];
  let resources: McpResource[] = [];
  let prompts: McpPrompt[] = [];

  const listAll = async (method: string): Promise<unknown[]> => {
    const pages: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = asRecord(await call(method, cursor === undefined ? {} : { cursor }));
      pages.push(result);
      cursor = stringField(result, "nextCursor");
      if (cursor === undefined) break;
    }
    return pages;
  };

  if (caps["resources"] !== undefined) {
    try {
      for (const page of await listAll("resources/list")) resources.push(...asResources(page));
    } catch {
      resources = [];
    }
    tools.push(
      {
        name: `${prefix}_list_resources`,
        description: `List the resources the MCP server "${server.label}" exposes (uri, name, type).`,
        parameters: { type: "object", properties: {} },
        async run() {
          const fresh: McpResource[] = [];
          for (const page of await listAll("resources/list")) fresh.push(...asResources(page));
          resources = fresh;
          if (fresh.length === 0) return `${server.label} exposes no resources`;
          return fresh
            .map(
              (resource) =>
                `${resource.uri} — ${resource.name}${resource.mimeType !== undefined ? ` (${resource.mimeType})` : ""}` +
                `${resource.description !== undefined ? `: ${resource.description}` : ""}`,
            )
            .join("\n");
        },
      },
      {
        name: `${prefix}_read_resource`,
        description: `Read one resource from the MCP server "${server.label}" by uri (see ${prefix}_list_resources).`,
        parameters: {
          type: "object",
          properties: { uri: { type: "string", description: "The resource uri" } },
          required: ["uri"],
        },
        async run(args) {
          const uri = typeof args["uri"] === "string" ? args["uri"].trim() : "";
          if (uri.length === 0) throw new Error("uri is required");
          return flattenResourceContents(await call("resources/read", { uri }));
        },
      },
    );
  }

  if (caps["prompts"] !== undefined) {
    try {
      for (const page of await listAll("prompts/list")) prompts.push(...asPrompts(page));
    } catch {
      prompts = [];
    }
    tools.push(
      {
        name: `${prefix}_list_prompts`,
        description: `List the prompt templates the MCP server "${server.label}" offers, with their arguments.`,
        parameters: { type: "object", properties: {} },
        async run() {
          const fresh: McpPrompt[] = [];
          for (const page of await listAll("prompts/list")) fresh.push(...asPrompts(page));
          prompts = fresh;
          if (fresh.length === 0) return `${server.label} offers no prompts`;
          return fresh
            .map((prompt) => {
              const args = prompt.arguments
                .map((arg) => (arg.required === true ? arg.name : `${arg.name}?`))
                .join(", ");
              return `${prompt.name}(${args})${prompt.description !== undefined ? ` — ${prompt.description}` : ""}`;
            })
            .join("\n");
        },
      },
      {
        name: `${prefix}_get_prompt`,
        description:
          `Get one prompt template from the MCP server "${server.label}" filled with arguments ` +
          `(see ${prefix}_list_prompts). The result is text to follow for this task.`,
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "The prompt name" },
            arguments: {
              type: "object",
              description: "Argument values by name, as strings",
              additionalProperties: { type: "string" },
            },
          },
          required: ["name"],
        },
        async run(args) {
          const name = typeof args["name"] === "string" ? args["name"].trim() : "";
          if (name.length === 0) throw new Error("name is required");
          const given = asRecord(args["arguments"]);
          const promptArgs: Record<string, string> = {};
          for (const [key, value] of Object.entries(given)) {
            if (typeof value === "string") promptArgs[key] = value;
            else if (typeof value === "number" || typeof value === "boolean") promptArgs[key] = String(value);
          }
          return flattenPromptMessages(await call("prompts/get", { name, arguments: promptArgs }));
        },
      },
    );
  }

  return { resources, prompts, tools };
}
