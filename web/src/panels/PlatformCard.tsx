import { useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { notifyPermissionNote, requestNotifyPermission } from "../notifications.js";

interface PlatformSettings {
  notifications: boolean;
  autostart: boolean;
}

/**
 * The desktop switches: notifications and start-at-login. Like every
 * setting they are synced — off on the phone is off on the PC — and each
 * device applies them to itself: the OS entry is per machine, the switch
 * is not. A phone has no login to start at, so there the autostart switch
 * still saves and simply takes effect on the desktops.
 */
export function PlatformCard({ client }: { client: ChainClient }): ReactElement {
  const [settings, setSettings] = useState<PlatformSettings | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void client
      .request<{ notifications?: boolean; autostart?: boolean }>("platform_settings")
      .then((answer) => {
        if (alive && typeof answer.notifications === "boolean" && typeof answer.autostart === "boolean") {
          setSettings({ notifications: answer.notifications, autostart: answer.autostart });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client]);

  function change(patch: Partial<PlatformSettings>): void {
    setNote(null);
    void (async () => {
      // Permission is asked from the toggle itself: a user gesture is the
      // only moment a browser will answer the question.
      if (patch.notifications === true) {
        const permission = await requestNotifyPermission();
        if (permission === "denied") {
          setNote("Notifications are blocked for Roan in this browser; allow them in the site settings.");
        } else if (permission === "unsupported") {
          setNote("This browser has no notifications; the desktop app can still show them.");
        }
      }
      const answer = await client.request<{
        ok?: boolean;
        notifications?: boolean;
        autostart?: boolean;
        error?: string;
      }>("platform_settings", patch);
      if (answer.ok === true && typeof answer.notifications === "boolean" && typeof answer.autostart === "boolean") {
        setSettings({ notifications: answer.notifications, autostart: answer.autostart });
      } else {
        setNote(answer.error ?? "could not change the setting");
      }
    })().catch((error: unknown) =>
      setNote(error instanceof Error ? error.message : "could not change the setting"),
    );
  }

  const permissionNote = notifyPermissionNote();
  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">This device and your desktops</h2>
      </header>
      <p className="panel__sub">
        {settings === null
          ? "Checking…"
          : settings.notifications
            ? "Notifications on: a finished turn, an ended job, or a question waiting on you can reach the desktop."
            : "Notifications off: Roan stays quiet outside the app."}
      </p>
      <button
        type="button"
        className="panel__secondary"
        aria-pressed={settings?.notifications ?? false}
        disabled={settings === null}
        onClick={() => settings !== null && change({ notifications: !settings.notifications })}
      >
        {settings?.notifications ? "Turn notifications off" : "Turn notifications on"}
      </button>
      {permissionNote !== null ? <p className="panel__sub">{permissionNote}</p> : null}
      <p className="panel__sub">
        {settings === null
          ? "Checking…"
          : settings.autostart
            ? "Start at login on: each desktop opens Roan when you log in."
            : "Start at login off: desktops open Roan only when you do."}
      </p>
      <button
        type="button"
        className="panel__secondary"
        aria-pressed={settings?.autostart ?? false}
        disabled={settings === null}
        onClick={() => settings !== null && change({ autostart: !settings.autostart })}
      >
        {settings?.autostart ? "Do not start at login" : "Start at login"}
      </button>
      <p className="panel__sub">Both apply to all your devices, like every setting.</p>
      {note !== null ? <p className="panel__status" role="status">{note}</p> : null}
    </section>
  );
}

export default PlatformCard;
