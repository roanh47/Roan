import { useCallback, useEffect, useState, type ReactElement } from "react";

import type { ChainClient } from "../chain.js";

/** One plugin as the loader reported it (`plugins_list`). */
export interface PluginReportReply {
  id: string;
  kind: string;
  source: "bundled" | "home";
  ok: boolean;
  capabilities?: string[];
  error?: string;
}

interface PluginsPanelProps {
  client: Pick<ChainClient, "request">;
}

/**
 * The plugins screen: what loaded on this device, where it came from, and
 * what failed. Read-only on purpose — plugins are folders in the Roan home
 * (synced like everything else) plus the ones built into this build; adding
 * or removing one is a file operation, and this page is where the result,
 * including load errors, is visible instead of silent.
 */
export function PluginsPanel({ client }: PluginsPanelProps): ReactElement {
  const [plugins, setPlugins] = useState<readonly PluginReportReply[] | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback((): void => {
    void client
      .request<{ plugins?: PluginReportReply[] }>("plugins_list")
      .then((answer) => {
        setPlugins(answer.plugins ?? []);
        setNote(null);
      })
      .catch((error: unknown) =>
        setNote(error instanceof Error ? error.message : "no answer from the daemon"),
      );
  }, [client]);

  useEffect(refresh, [refresh]);

  return (
    <section className="panel">
      <h2 className="panel__title">Plugins</h2>
      <p className="panel__intro">
        Plugins add tools and web backends, and each one declares in its manifest which of those
        it may register. They still run inside Roan on this device, so only keep plugins you
        trust in your Roan home&apos;s <code>plugins</code> folder.
      </p>
      {note !== null ? (
        <p className="panel__note" role="status">
          {note}
        </p>
      ) : null}
      <button type="button" className="panel__refresh" onClick={refresh}>
        Refresh
      </button>
      {plugins === null ? (
        <p className="panel__empty">Asking the daemon what loaded…</p>
      ) : plugins.length === 0 ? (
        <p className="panel__empty">No plugins loaded on this device.</p>
      ) : (
        <ul className="panel__list">
          {plugins.map((plugin, index) => (
            <li
              key={`${plugin.source}:${plugin.id}:${String(index)}`}
              className="panel__row panel__row--static"
            >
              <div>
                <div className="panel__path">{plugin.id}</div>
                <div className="panel__sub">
                  {plugin.kind} · {plugin.source === "bundled" ? "built in" : "from your home folder"} ·{" "}
                  {plugin.ok ? "loaded" : "failed to load"}
                  {plugin.capabilities !== undefined && plugin.capabilities.length > 0
                    ? ` · may register: ${plugin.capabilities.join(", ")}`
                    : " · declares no capabilities"}
                </div>
                {!plugin.ok && plugin.error !== undefined && plugin.error.length > 0 ? (
                  <div className="panel__sub" role="alert">
                    {plugin.error}
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
