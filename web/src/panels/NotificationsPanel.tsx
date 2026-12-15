import { useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { notifyPermissionNote, requestNotifyPermission } from "../notifications.js";

/** The daemon's notification preferences, mirrored for the screen. */
export interface NotificationPrefs {
  turnDone: boolean;
  jobDone: boolean;
  question: boolean;
  approval: boolean;
  quietStart: string | null;
  quietEnd: string | null;
}

interface PlatformAnswer {
  ok?: boolean;
  notifications?: boolean;
  notificationPrefs?: NotificationPrefs;
  error?: string;
}

const KINDS: readonly { key: "turnDone" | "jobDone" | "question" | "approval"; label: string; hint: string }[] = [
  { key: "turnDone", label: "Turn finished", hint: "Roan answered while you were elsewhere" },
  { key: "jobDone", label: "Background job ended", hint: "a command left running finished or failed" },
  { key: "question", label: "Roan has a question", hint: "the turn is waiting on your answer" },
  { key: "approval", label: "Approval needed", hint: "a tool call is waiting for your yes or no" },
];

/**
 * Notifications, in detail: the master switch, one switch per kind, and a
 * quiet-hours window. All synced (rule 9) — set them on the phone and the
 * PC follows. The daemon applies them at the sender, so a notification
 * that exists is one that may show; quiet hours read each device's local
 * clock and silence approvals too, because the owner set the window.
 */
export function NotificationsPanel({ client }: { client: ChainClient }): ReactElement {
  const [master, setMaster] = useState<boolean | null>(null);
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void client
      .request<PlatformAnswer>("platform_settings")
      .then((answer) => {
        if (!alive) return;
        if (typeof answer.notifications === "boolean") setMaster(answer.notifications);
        if (answer.notificationPrefs !== undefined) setPrefs(answer.notificationPrefs);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client]);

  function save(patch: { notifications?: boolean; notificationPrefs?: Partial<NotificationPrefs> }): void {
    setNote(null);
    void (async () => {
      if (patch.notifications === true) {
        const permission = await requestNotifyPermission();
        if (permission === "denied") {
          setNote("Notifications are blocked for Roan in this browser; allow them in the site settings.");
        } else if (permission === "unsupported") {
          setNote("This browser has no notifications; the desktop app can still show them.");
        }
      }
      const answer = await client.request<PlatformAnswer>("platform_settings", patch);
      if (answer.ok === true) {
        if (typeof answer.notifications === "boolean") setMaster(answer.notifications);
        if (answer.notificationPrefs !== undefined) setPrefs(answer.notificationPrefs);
      } else {
        setNote(answer.error ?? "could not change the setting");
      }
    })().catch((error: unknown) =>
      setNote(error instanceof Error ? error.message : "could not change the setting"),
    );
  }

  const permissionNote = notifyPermissionNote();
  const quietOn = prefs !== null && prefs.quietStart !== null && prefs.quietEnd !== null;

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Notifications</h2>
      </header>
      <p className="panel__sub">
        {master === null
          ? "Checking…"
          : master
            ? "Notifications on: the kinds below can reach you outside the app."
            : "Notifications off: Roan stays quiet outside the app, whatever the kinds say."}
      </p>
      <button
        type="button"
        className="panel__secondary"
        aria-pressed={master ?? false}
        disabled={master === null}
        onClick={() => master !== null && save({ notifications: !master })}
      >
        {master ? "Turn notifications off" : "Turn notifications on"}
      </button>
      {permissionNote !== null ? <p className="panel__sub">{permissionNote}</p> : null}

      <h3 className="panel__subtitle">What may interrupt you</h3>
      <ul className="panel__list">
        {KINDS.map((kind) => {
          const on = prefs?.[kind.key] ?? true;
          return (
            <li key={kind.key} className="panel__item appearance__row">
              <span className="panel__path">{kind.label}</span>
              <span className="panel__src">{kind.hint}</span>
              <button
                type="button"
                className="panel__secondary"
                aria-pressed={on}
                aria-label={`${kind.label} notifications`}
                disabled={prefs === null}
                onClick={() => save({ notificationPrefs: { [kind.key]: !on } })}
              >
                {on ? "On" : "Off"}
              </button>
            </li>
          );
        })}
      </ul>

      <h3 className="panel__subtitle">Quiet hours</h3>
      <p className="panel__sub">
        {quietOn
          ? `Quiet from ${prefs.quietStart ?? ""} to ${prefs.quietEnd ?? ""} on each device's local clock — nothing interrupts, approvals included.`
          : "No quiet hours: notifications may arrive at any time."}
      </p>
      <div className="notifications__quiet">
        <label className="notifications__time">
          From
          <input
            type="time"
            aria-label="Quiet hours start"
            value={prefs?.quietStart ?? ""}
            disabled={prefs === null}
            onChange={(event) => {
              const value = event.target.value;
              if (value.length === 0) {
                save({ notificationPrefs: { quietStart: null, quietEnd: null } });
              } else {
                save({
                  notificationPrefs: {
                    quietStart: value,
                    quietEnd: prefs?.quietEnd ?? "07:00",
                  },
                });
              }
            }}
          />
        </label>
        <label className="notifications__time">
          To
          <input
            type="time"
            aria-label="Quiet hours end"
            value={prefs?.quietEnd ?? ""}
            disabled={prefs === null}
            onChange={(event) => {
              const value = event.target.value;
              if (value.length === 0) {
                save({ notificationPrefs: { quietStart: null, quietEnd: null } });
              } else {
                save({
                  notificationPrefs: {
                    quietStart: prefs?.quietStart ?? "23:00",
                    quietEnd: value,
                  },
                });
              }
            }}
          />
        </label>
        {quietOn ? (
          <button
            type="button"
            className="panel__secondary"
            onClick={() => save({ notificationPrefs: { quietStart: null, quietEnd: null } })}
          >
            Clear quiet hours
          </button>
        ) : null}
      </div>
      <p className="panel__sub">These choices apply to all your devices, like every setting.</p>
      {note !== null ? <p className="panel__status" role="status">{note}</p> : null}
    </section>
  );
}
