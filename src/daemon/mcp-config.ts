/**
 * Parsing and validating `mcp.json`, the synced MCP server list.
 *
 * The file travels with the env; the screen edits it as text. Until now the
 * daemon stored whatever JSON it was given and reported `started: false`
 * without ever looking inside, so a typo'd server entry failed silently.
 * This module is the one place that knows the shape: `{ servers: { name:
 * { command, args?, env? } | { url, headers? } } }`. It validates on save
 * and summarises on list, so the screen can show real servers and real
 * errors instead of implying everything is fine.
 */

export interface McpServerSummary {
  readonly name: string;
  readonly transport: "stdio" | "http";
  /** The command line or URL, for display. Never includes env/header values. */
  readonly target: string;
}

export interface McpConfigReport {
  readonly servers: McpServerSummary[];
  readonly errors: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringMap(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

/** Validates parsed mcp.json content; errors name the server and the field. */
export function validateMcpConfig(parsed: unknown): McpConfigReport {
  const servers: McpServerSummary[] = [];
  const errors: string[] = [];
  if (!isRecord(parsed)) return { servers, errors: ["mcp.json must be a JSON object"] };
  const raw = parsed["servers"];
  if (raw === undefined) return { servers, errors: [] };
  if (!isRecord(raw)) return { servers, errors: ['"servers" must be an object keyed by server name'] };

  for (const [name, entry] of Object.entries(raw)) {
    if (name.trim().length === 0) {
      errors.push("a server name is empty");
      continue;
    }
    if (!isRecord(entry)) {
      errors.push(`server "${name}" must be an object`);
      continue;
    }
    const command = entry["command"];
    const url = entry["url"];
    if (typeof command === "string" && command.length > 0 && typeof url === "string") {
      errors.push(`server "${name}" has both "command" and "url"; pick one transport`);
      continue;
    }
    if (typeof command === "string" && command.length > 0) {
      const args = entry["args"];
      if (args !== undefined && !(Array.isArray(args) && args.every((a) => typeof a === "string"))) {
        errors.push(`server "${name}": "args" must be an array of strings`);
        continue;
      }
      if (entry["env"] !== undefined && !stringMap(entry["env"])) {
        errors.push(`server "${name}": "env" must map names to strings`);
        continue;
      }
      const shown = Array.isArray(args) && args.length > 0 ? `${command} ${(args as string[]).join(" ")}` : command;
      servers.push({ name, transport: "stdio", target: shown });
    } else if (typeof url === "string" && url.length > 0) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        errors.push(`server "${name}": "url" is not a valid URL`);
        continue;
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        errors.push(`server "${name}": "url" must be http or https`);
        continue;
      }
      if (entry["headers"] !== undefined && !stringMap(entry["headers"])) {
        errors.push(`server "${name}": "headers" must map names to strings`);
        continue;
      }
      servers.push({ name, transport: "http", target: url });
    } else {
      errors.push(`server "${name}" needs a "command" (stdio) or a "url" (http)`);
    }
  }
  return { servers, errors };
}

/** Parses mcp.json text and validates it; a syntax error is one clear error. */
export function parseMcpConfig(text: string): McpConfigReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { servers: [], errors: [`mcp.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  return validateMcpConfig(parsed);
}
