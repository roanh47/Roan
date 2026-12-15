import { useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

interface RestoreAnswer {
  ok?: boolean;
  imported?: number;
  parkedBackup?: string | null;
  error?: string;
}

/**
 * Restore a backup bundle folder, a chain export, or import one
 * exported conversation. Restore replaces this device's chain, so it has a
 * confirm step that says exactly what happens: the current chain is parked
 * aside first (nothing deleted), then Roan restarts into the restored chain.
 */
export function RestoreCard({ client }: { client: ChainClient }): ReactElement {
  const [path, setPath] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [sessionPath, setSessionPath] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function restore(): Promise<void> {
    setBusy(true);
    setNote(null);
    try {
      const answer = await client.request<RestoreAnswer>("restore_backup", {
        path: path.trim(),
        confirm: true,
      });
      if (answer.ok === true) {
        setNote(
          `Restored ${String(answer.imported ?? 0)} events. The previous chain was parked at ` +
            `${answer.parkedBackup ?? "a timestamped archive"}. Roan is restarting into the restored chain.`,
        );
        setConfirming(false);
      } else {
        setNote(answer.error ?? "restore failed");
      }
    } catch (error: unknown) {
      setNote(error instanceof Error ? error.message : "restore failed");
    } finally {
      setBusy(false);
    }
  }

  async function importSession(): Promise<void> {
    setBusy(true);
    setNote(null);
    try {
      const answer = await client.request<{ ok?: boolean; title?: string; messages?: number; error?: string }>(
        "import_session",
        { path: sessionPath.trim() },
      );
      setNote(
        answer.ok === true
          ? `Imported "${answer.title ?? "conversation"}" (${String(answer.messages ?? 0)} messages) as a new chat.`
          : (answer.error ?? "import failed"),
      );
    } catch (error: unknown) {
      setNote(error instanceof Error ? error.message : "import failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Restore &amp; import</h2>
      </header>
      <p className="panel__sub">
        Restore replaces this device&apos;s chain with a backup bundle folder from the Backups
        card above, or a chain export file. The backup is verified against its manifest checksum
        first, and a changed or truncated one is refused. The current chain is parked aside first — exported
        and archived under a timestamp, never deleted — and Roan restarts into the restored
        chain. Other devices keep the chain they have; a restored chain is its own.
      </p>
      <label className="panel__label" htmlFor="restore-path">
        Backup bundle folder or chain file on this device
      </label>
      <input
        id="restore-path"
        className="panel__input"
        value={path}
        onChange={(event) => {
          setPath(event.target.value);
          setConfirming(false);
        }}
        placeholder="~/…/backups/backup-… or ~/…/exports/chain-….jsonl"
      />
      {confirming ? (
        <div className="panel__leave">
          <p className="panel__leave-text">
            Replace this device&apos;s chain with {path.trim()}? The current chain is parked
            aside first and Roan restarts. This does not touch your other devices.
          </p>
          <div className="panel__leave-row">
            <button type="button" className="panel__leave-cancel" onClick={() => setConfirming(false)}>
              Keep current chain
            </button>
            <button
              type="button"
              className="panel__leave-go"
              disabled={busy}
              onClick={() => void restore()}
            >
              Park current &amp; restore
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="panel__secondary"
          disabled={busy || path.trim().length === 0}
          onClick={() => setConfirming(true)}
        >
          Restore chain backup…
        </button>
      )}
      <p className="panel__sub">
        Or import one exported conversation (markdown or JSONL) as a new chat in this chain:
      </p>
      <label className="panel__label" htmlFor="import-session-path">
        Conversation export file on this device
      </label>
      <input
        id="import-session-path"
        className="panel__input"
        value={sessionPath}
        onChange={(event) => setSessionPath(event.target.value)}
        placeholder="~/…/exports/conversation-….md"
      />
      <button
        type="button"
        className="panel__secondary"
        disabled={busy || sessionPath.trim().length === 0}
        onClick={() => void importSession()}
      >
        Import conversation
      </button>
      {note !== null ? <p className="panel__status" role="status">{note}</p> : null}
    </section>
  );
}
