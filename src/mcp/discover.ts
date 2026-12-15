import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Finding MCP servers other agents already configured on this device.
 *
 * Claude Desktop, Claude Code, Cursor, VS Code, Windsurf, Gemini CLI, Zed
 * and Codex each keep a list somewhere under the home folder (plus a
 * project-local `.mcp.json` family in the workspace). The scanner reads
 * those files — never writes them — and offers what it finds; importing
 * is the owner's tap in the app, through the ordinary `mcp_server_save`
 * frame, so a discovered server becomes chain config like any other.
 *
 * Secrets do not travel: `env` and `headers` blocks are dropped unread
 * beyond noting they existed (`droppedSecrets`), because another agent's
 * token is not Roan's to copy into the chain. A server that needs one
 * will say so when it fails to connect, and the owner adds it on the
 * Connections screen like any other sign-in.
 */

export interface DiscoveredServer {
  /** Suggested chain id: a slug of the name, unique within the scan. */
  readonly id: string;
  readonly label: string;
  readonly transport: "http" | "stdio";
  readonly url?: string;
  readonly command?: string;
  /** Which agent's config named it, e.g. "Cursor". */
  readonly source: string;
  /** The file it was read from, for the owner to check. */
  readonly path: string;
  /** True when an env/headers block was present and deliberately dropped. */
  readonly droppedSecrets: boolean;
}

interface Candidate {
  readonly source: string;
  readonly path: string;
  readonly kind: "json" | "toml";
}

/** Where each agent keeps its list, relative to the user's home folder. */
export function candidateFiles(home: string, workspace: string | null): Candidate[] {
  const at = (source: string, ...parts: string[]): Candidate => ({
    source,
    path: join(home, ...parts),
    kind: "json",
  });
  const out: Candidate[] = [
    at("Claude Desktop", "Library", "Application Support", "Claude", "claude_desktop_config.json"),
    at("Claude Desktop", "AppData", "Roaming", "Claude", "claude_desktop_config.json"),
    at("Claude Desktop", ".config", "Claude", "claude_desktop_config.json"),
    at("Claude Code", ".claude.json"),
    at("Cursor", ".cursor", "mcp.json"),
    at("VS Code", ".config", "Code", "User", "mcp.json"),
    at("VS Code", "Library", "Application Support", "Code", "User", "mcp.json"),
    at("VS Code", "AppData", "Roaming", "Code", "User", "mcp.json"),
    at("Windsurf", ".codeium", "windsurf", "mcp_config.json"),
    at("Gemini CLI", ".gemini", "settings.json"),
    at("Zed", ".config", "zed", "settings.json"),
    { source: "Codex", path: join(home, ".codex", "config.toml"), kind: "toml" },
  ];
  if (workspace !== null && workspace.length > 0) {
    out.push(
      { source: "Workspace", path: join(workspace, ".mcp.json"), kind: "json" },
      { source: "Cursor (workspace)", path: join(workspace, ".cursor", "mcp.json"), kind: "json" },
      { source: "VS Code (workspace)", path: join(workspace, ".vscode", "mcp.json"), kind: "json" },
    );
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function slug(name: string): string {
  const clean = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return clean.length > 0 ? clean : "mcp-server";
}

/** One config entry → a server, or null when it names nothing dialable. */
function readEntry(
  name: string,
  raw: unknown,
  source: string,
  path: string,
): Omit<DiscoveredServer, "id"> | null {
  const entry = asRecord(raw);
  const droppedSecrets =
    Object.keys(asRecord(entry["env"])).length > 0 ||
    Object.keys(asRecord(entry["headers"])).length > 0;
  const url = [entry["url"], entry["serverUrl"], entry["httpUrl"]].find(
    (value): value is string => typeof value === "string" && /^https?:\/\//.test(value),
  );
  if (url !== undefined) {
    return { label: name, transport: "http", url, source, path, droppedSecrets };
  }
  const command = typeof entry["command"] === "string" ? entry["command"].trim() : "";
  if (command.length === 0) return null;
  const args = Array.isArray(entry["args"])
    ? entry["args"].filter((arg): arg is string => typeof arg === "string")
    : [];
  // The daemon stores a stdio server as one command line; quote args that
  // carry spaces so the line still splits the way the other agent meant.
  const line = [command, ...args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg))].join(" ");
  return { label: name, transport: "stdio", command: line, source, path, droppedSecrets };
}

/** Every server map shape the known agents use, in one parsed JSON file. */
export function serversFromJson(
  parsed: unknown,
  source: string,
  path: string,
): Omit<DiscoveredServer, "id">[] {
  const root = asRecord(parsed);
  const maps: Record<string, unknown>[] = [
    asRecord(root["mcpServers"]),
    asRecord(root["servers"]),
    asRecord(root["context_servers"]),
  ];
  // Claude Code keeps per-project lists beside the global one.
  for (const project of Object.values(asRecord(root["projects"]))) {
    maps.push(asRecord(asRecord(project)["mcpServers"]));
  }
  const out: Omit<DiscoveredServer, "id">[] = [];
  for (const map of maps) {
    for (const [name, entry] of Object.entries(map)) {
      const server = readEntry(name, entry, source, path);
      if (server !== null) out.push(server);
    }
  }
  return out;
}

/** Codex's `[mcp_servers.<name>]` tables: command/args or url, nothing else. */
export function serversFromToml(
  text: string,
  source: string,
  path: string,
): Omit<DiscoveredServer, "id">[] {
  const out: Omit<DiscoveredServer, "id">[] = [];
  let current: { name: string; fields: Record<string, unknown> } | null = null;
  const flush = (): void => {
    if (current === null) return;
    const server = readEntry(current.name, current.fields, source, path);
    if (server !== null) out.push(server);
    current = null;
  };
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    const table = /^\[mcp_servers\.([A-Za-z0-9_-]+)\]$/.exec(line);
    if (table !== null) {
      flush();
      current = { name: table[1] ?? "", fields: {} };
      continue;
    }
    if (line.startsWith("[")) {
      flush();
      continue;
    }
    if (current === null) continue;
    const pair = /^([A-Za-z_]+)\s*=\s*(.+)$/.exec(line);
    if (pair === null) continue;
    const key = pair[1] ?? "";
    const value = (pair[2] ?? "").trim();
    if (key === "command" || key === "url") {
      const quoted = /^"([^"]*)"$/.exec(value);
      if (quoted !== null) current.fields[key] = quoted[1];
    } else if (key === "args") {
      current.fields["args"] = [...value.matchAll(/"([^"]*)"/g)].map((match) => match[1] ?? "");
    } else if (key === "env" || key === "headers") {
      current.fields[key] = { present: true };
    }
  }
  flush();
  return out;
}

/**
 * Scans this device. Missing or malformed files are simply not sources —
 * another agent's broken config is not Roan's error to report. The same
 * server named by two agents is offered once (first source wins), and
 * ids are made unique so importing two same-named servers cannot clash.
 */
export async function discoverMcpServers(
  home: string,
  workspace: string | null,
): Promise<DiscoveredServer[]> {
  const seen = new Set<string>();
  const usedIds = new Set<string>();
  const out: DiscoveredServer[] = [];
  for (const candidate of candidateFiles(home, workspace)) {
    let text: string;
    try {
      text = await readFile(candidate.path, "utf8");
    } catch {
      continue;
    }
    let found: Omit<DiscoveredServer, "id">[];
    try {
      found =
        candidate.kind === "toml"
          ? serversFromToml(text, candidate.source, candidate.path)
          : serversFromJson(JSON.parse(text) as unknown, candidate.source, candidate.path);
    } catch {
      continue;
    }
    for (const server of found) {
      const address = server.url ?? server.command ?? "";
      const key = `${server.transport}:${address}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let id = slug(server.label);
      for (let n = 2; usedIds.has(id); n += 1) id = `${slug(server.label)}-${String(n)}`;
      usedIds.add(id);
      out.push({ id, ...server });
    }
  }
  return out;
}
