import { useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

/**
 * "Find MCP servers on this device": the daemon scans other agents'
 * config files (Claude, Cursor, VS Code, …) and offers what it finds.
 * Nothing is imported until Add is tapped, and Add is the ordinary
 * mcp_server_save frame — a discovered server is chain config like any
 * other, synced to every device. Secrets from those files never arrive
 * here; a server that had env/headers says so, so the owner knows a
 * sign-in may still be needed on Connections.
 */

export interface DiscoveredServer {
  id: string;
  label: string;
  transport: "http" | "stdio";
  url?: string;
  command?: string;
  source: string;
  path: string;
  droppedSecrets: boolean;
  alreadyConfigured: boolean;
}

export function McpDiscoverCard({
  client,
  onImported,
}: {
  client: ChainClient;
  onImported: () => void;
}): ReactElement {
  const [found, setFound] = useState<DiscoveredServer[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function scan(): void {
    setBusy(true);
    void client
      .request<{ ok?: boolean; servers?: DiscoveredServer[]; error?: string }>("mcp_discover")
      .then((answer) => {
        setFound(answer.servers ?? []);
        setNote(answer.ok === true ? null : (answer.error ?? "the scan did not answer"));
      })
      .catch((error: unknown) =>
        setNote(error instanceof Error ? error.message : "the scan did not answer"),
      )
      .finally(() => setBusy(false));
  }

  function add(server: DiscoveredServer): void {
    void client
      .request("mcp_server_save", {
        id: server.id,
        label: server.label,
        transport: server.transport,
        ...(server.url !== undefined ? { url: server.url } : {}),
        ...(server.command !== undefined ? { command: server.command } : {}),
        enabled: true,
      })
      .then(() => {
        setFound((current) =>
          (current ?? []).map((entry) =>
            entry.id === server.id ? { ...entry, alreadyConfigured: true } : entry,
          ),
        );
        onImported();
      })
      .catch((error: unknown) =>
        setNote(error instanceof Error ? error.message : "the server did not save"),
      );
  }

  return (
    <div className="panel__form">
      <span className="panel__path">Servers from other agents</span>
      <span className="panel__sub">
        Look in the MCP lists Claude, Cursor, VS Code and friends keep on this device. Nothing is
        added until you tap Add, and their tokens are never copied.
      </span>
      <button type="button" className="panel__secondary" disabled={busy} onClick={scan}>
        {busy ? "Looking…" : "Find MCP servers on this device"}
      </button>
      {note !== null ? <p className="panel__note" role="status">{note}</p> : null}
      {found !== null && found.length === 0 ? (
        <p className="panel__sub" role="status">
          No MCP servers found in other agents' configs on this device.
        </p>
      ) : null}
      {found !== null && found.length > 0 ? (
        <ul className="panel__list">
          {found.map((server) => (
            <li key={`${server.source}:${server.id}`} className="toolrow">
              <span className="toolrow__name">{server.label}</span>
              <span className="toolrow__source">
                {server.source} · {server.transport === "http" ? server.url : server.command}
                {server.droppedSecrets ? " · had a token we did not copy" : ""}
              </span>
              {server.alreadyConfigured ? (
                <span className="toolrow__source">already added</span>
              ) : (
                <button type="button" className="panel__secondary" onClick={() => add(server)}>
                  Add
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export default McpDiscoverCard;
