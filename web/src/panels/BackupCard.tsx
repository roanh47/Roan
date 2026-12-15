import { useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

interface BackupLatest {
  path: string;
  createdAt: string;
  count: number;
  head: number;
  sessions: number;
}

interface BackupAnswer {
  ok?: boolean;
  enabled?: boolean;
  schedule?: string;
  keep?: number;
  dir?: string;
  count?: number;
  latest?: BackupLatest | null;
  status?: BackupAnswer;
  path?: string;
  error?: string;
}

const SCHEDULES: readonly { value: string; label: string }[] = [
  { value: "daily 03:30", label: "Every day at 03:30" },
  { value: "daily 12:00", label: "Every day at 12:00" },
  { value: "weekly sun 03:30", label: "Every Sunday at 03:30" },
  { value: "every 24h", label: "Every 24 hours" },
  { value: "every 12h", label: "Every 12 hours" },
];

/**
 * Scheduled backups of the chain and config. The schedule is a synced
 * setting — set it here and every device follows it — while the bundles
 * are this device's own copies under its backups folder, each verified
 * against its manifest when written. A bundle carries the config (and
 * its key), so the card says to treat the folder as a secret.
 */
export function BackupCard({ client }: { client: ChainClient }): ReactElement {
  const [status, setStatus] = useState<BackupAnswer | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void client
      .request<BackupAnswer>("backup_status")
      .then((answer) => {
        if (alive && answer.ok === true) setStatus(answer);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client]);

  async function act(kind: string, data?: Record<string, unknown>): Promise<void> {
    setBusy(true);
    setNote(null);
    try {
      const answer = await client.request<BackupAnswer>(kind, data);
      if (answer.ok === true) {
        setStatus(answer.status ?? answer);
        if (kind === "backup_now") {
          setNote(`Backup written and verified: ${answer.path ?? "the backups folder"}.`);
        }
      } else {
        setNote(answer.error ?? "the daemon refused");
      }
    } catch (error: unknown) {
      setNote(error instanceof Error ? error.message : "the daemon did not answer");
    } finally {
      setBusy(false);
    }
  }

  const enabled = status?.enabled ?? true;
  const schedule = status?.schedule ?? "daily 03:30";
  const knownSchedule = SCHEDULES.some((entry) => entry.value === schedule);

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Backups</h2>
      </header>
      <p className="panel__sub">
        {status === null
          ? "Checking this device's backups…"
          : enabled
            ? `On: this device backs up its chain and config (${schedule}), keeping the newest ${String(status.keep ?? 7)}. ` +
              "The schedule is the same on every device; each device keeps its own bundles."
            : "Off: no scheduled backups. The schedule is the same on every device, so this is off everywhere."}
      </p>
      {status?.latest != null ? (
        <p className="panel__sub">
          Latest on this device: {status.latest.createdAt} — {String(status.latest.count)} events,{" "}
          {String(status.latest.sessions)} chats, verified against its manifest.{" "}
          {String(status.count ?? 0)} bundle(s) in {status.dir ?? "the backups folder"}.
        </p>
      ) : status !== null ? (
        <p className="panel__sub">No backup bundle on this device yet; the first one is due now.</p>
      ) : null}
      <label className="panel__label" htmlFor="backup-schedule">
        Schedule
      </label>
      <select
        id="backup-schedule"
        className="panel__input"
        value={knownSchedule ? schedule : "daily 03:30"}
        disabled={busy || status === null}
        onChange={(event) => void act("backup_settings", { schedule: event.target.value })}
      >
        {SCHEDULES.map((entry) => (
          <option key={entry.value} value={entry.value}>
            {entry.label}
          </option>
        ))}
      </select>
      {!knownSchedule && status !== null ? (
        <p className="panel__hint">Current schedule from another device: {schedule}</p>
      ) : null}
      <label className="panel__label" htmlFor="backup-keep">
        Keep newest bundles
      </label>
      <input
        id="backup-keep"
        className="panel__input"
        type="number"
        min={1}
        max={100}
        value={status?.keep ?? 7}
        disabled={busy || status === null}
        onChange={(event) => {
          const keep = Number(event.target.value);
          if (Number.isSafeInteger(keep) && keep >= 1 && keep <= 100) {
            void act("backup_settings", { keep });
          }
        }}
      />
      <div className="panel__leave-row">
        <button
          type="button"
          className="panel__secondary"
          disabled={busy || status === null}
          onClick={() => void act("backup_settings", { enabled: !enabled })}
        >
          {enabled ? "Turn scheduled backups off" : "Turn scheduled backups on"}
        </button>
        <button
          type="button"
          className="panel__secondary"
          disabled={busy}
          onClick={() => void act("backup_now")}
        >
          Back up now
        </button>
      </div>
      <p className="panel__hint">
        A bundle holds the whole chain and the config, including the model key — treat the backups
        folder as a secret. Restore one from the Restore card below.
      </p>
      {note !== null ? <p className="panel__status" role="status">{note}</p> : null}
    </section>
  );
}
