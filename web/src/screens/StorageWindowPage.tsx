import { useState } from "react";
import type { ReactElement } from "react";
import type { ChainClient } from "../chain.js";

/** The Android storage window: the shared storages as siblings of the home. */
export function StorageWindowPage({ client }: { client: ChainClient }): ReactElement {
  const [result, setResult] = useState<{ ok?: boolean; created?: string[]; existed?: string[]; refused?: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Storage window</h2>
      </header>
      <p className="panel__sub">
        The agent's home stays app-private; the shared storages appear next to it as windows —
        nothing is copied or moved. Android only, and it needs All files access.
      </p>
      <button
        type="button"
        className="panel__leave-open"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void client
            .request<{ ok?: boolean; created?: string[]; existed?: string[]; refused?: string | null }>("storage_window", {})
            .then((answer) => setResult(answer))
            .catch(() => setResult({ ok: false, refused: "the daemon did not answer" }))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? "Opening…" : "Open the storage window"}
      </button>
      {result !== null ? (
        <p className="panel__hint">
          {result.refused !== null && result.refused !== undefined
            ? result.refused
            : `Windows open: ${[...(result.created ?? []), ...(result.existed ?? [])].join(", ")}`}
        </p>
      ) : null}
    </section>
  );
}
