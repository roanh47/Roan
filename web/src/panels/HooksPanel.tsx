import { useCallback, useEffect, useState, type ReactElement } from "react";

import type { ChainClient } from "../chain.js";

/** What `hooks_status` answers: the synced file, and this device's verdict. */
export interface HooksStatusReply {
  ok?: boolean;
  error?: string;
  present?: boolean;
  trusted?: boolean;
  hash?: string | null;
  hooks?: Record<string, readonly string[] | undefined>;
}

interface HooksPanelProps {
  client: Pick<ChainClient, "request">;
}

/**
 * The hooks trust screen. `hooks.json` syncs to every device, but its shell
 * commands only run on a device after the owner trusted the exact content
 * there — so this page shows every command verbatim, warns plainly what
 * trusting means, and asks twice. Trust is per device and keyed by the
 * file's hash: any edit, local or synced, needs a fresh decision here.
 */
export function HooksPanel({ client }: HooksPanelProps): ReactElement {
  const [status, setStatus] = useState<HooksStatusReply | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const refresh = useCallback((): void => {
    void client
      .request<HooksStatusReply>("hooks_status")
      .then((answer) => {
        setStatus(answer);
        setNote(null);
      })
      .catch((error: unknown) =>
        setNote(error instanceof Error ? error.message : "no answer from the daemon"),
      );
  }, [client]);

  useEffect(refresh, [refresh]);

  function act(kind: "hooks_trust" | "hooks_untrust"): void {
    setBusy(true);
    setConfirming(false);
    void client
      .request<HooksStatusReply>(kind)
      .then((answer) => {
        if (answer.ok === false) {
          setNote(answer.error ?? "the daemon refused");
          return;
        }
        setStatus(answer);
        setNote(
          kind === "hooks_trust"
            ? "Trusted on this device. These commands will run here."
            : "Trust removed. Hooks no longer run on this device.",
        );
      })
      .catch((error: unknown) =>
        setNote(error instanceof Error ? error.message : "the daemon did not answer"),
      )
      .finally(() => setBusy(false));
  }

  const points = Object.entries(status?.hooks ?? {}).filter(
    (entry): entry is [string, readonly string[]] => (entry[1]?.length ?? 0) > 0,
  );
  const commandCount = points.reduce((total, [, commands]) => total + commands.length, 0);
  const present = status?.present === true;
  const trusted = status?.trusted === true;

  return (
    <section className="panel">
      <h2 className="panel__title">Hooks</h2>
      <p className="panel__intro">
        Hooks are shell commands Roan runs at moments in a turn. The file (
        <code>hooks.json</code>) syncs to every device, but the commands only run on a device
        after you trust the exact content on that device.
      </p>
      {note !== null ? (
        <p className="panel__note" role="status">
          {note}
        </p>
      ) : null}
      <button type="button" className="panel__refresh" onClick={refresh} disabled={busy}>
        Refresh
      </button>

      {status === null ? (
        <p className="panel__empty">Reading hooks.json…</p>
      ) : !present ? (
        <p className="panel__empty">
          No hooks.json in your Roan home, so no hooks run anywhere. Add one and it will sync
          here for a trust decision.
        </p>
      ) : (
        <>
          <p className="panel__status" role="status">
            {trusted
              ? "Trusted on this device — these commands run here."
              : "Not trusted on this device — these commands do not run here."}
            {typeof status.hash === "string" ? ` File hash ${status.hash.slice(0, 12)}…` : ""}
          </p>
          {commandCount === 0 ? (
            <p className="panel__empty">
              hooks.json is present, but no commands could be read from it. Check the file is
              valid JSON mapping hook points to lists of commands.
            </p>
          ) : (
            <ul className="panel__list">
              {points.map(([point, commands]) => (
                <li key={point} className="panel__row panel__row--static">
                  <div>
                    <div className="panel__path">{point}</div>
                    {commands.map((command) => (
                      <div key={command} className="panel__sub">
                        <code>{command}</code>
                      </div>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {!trusted && commandCount > 0 ? (
            <div role="alert">
              <p className="panel__note">
                Warning: trusting runs the commands above as shell commands on this device,
                with your account&apos;s access, at the moments named. They may have been
                written on another device and synced here. Read every line first. Trust
                covers only this exact file content on this device — any change asks again.
              </p>
              {confirming ? (
                <div className="panel__actionsrow">
                  <button
                    type="button"
                    className="panel__primary"
                    disabled={busy}
                    onClick={() => act("hooks_trust")}
                  >
                    Yes, trust and run these commands here
                  </button>
                  <button
                    type="button"
                    className="panel__secondary"
                    disabled={busy}
                    onClick={() => setConfirming(false)}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="panel__primary"
                  disabled={busy}
                  onClick={() => setConfirming(true)}
                >
                  Trust these hooks on this device…
                </button>
              )}
            </div>
          ) : null}

          {trusted ? (
            <button
              type="button"
              className="panel__secondary"
              disabled={busy}
              onClick={() => act("hooks_untrust")}
            >
              Stop trusting hooks on this device
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}
