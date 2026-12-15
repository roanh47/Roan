import { useEffect, useState, type ReactElement } from "react";
import { joinRecoveryHint } from "../onboarding.js";
import type { ChainSnapshot } from "../chain.js";
import { QrCode } from "../components/QrCode.js";
import { CommandPalette, type CommandAction } from "../components/CommandPalette.js";
import { ConnectionBanner } from "../components/ConnectionBanner.js";
import { Shortcuts } from "../components/Shortcuts.js";

export interface OnboardingScreenProps {
  snapshot: ChainSnapshot;
  notice: string | null;
  joinCode: string;
  onJoinCodeChange: (code: string) => void;
  onCreate: () => void;
  onJoin: () => void;
  onRetry: () => void;
  paletteActions: readonly CommandAction[];
  onRunPalette: (id: string) => void;
  shortcutsOpen: boolean;
  onCloseShortcuts: () => void;
  logText: string | null;
  onLoadLog: () => void;
}

/**
 * The first screen on a device that has no chain yet: create one here, join an
 * existing one, or read the daemon log when the socket never opens.
 */
export function OnboardingScreen({
  snapshot,
  notice,
  joinCode,
  onJoinCodeChange,
  onCreate,
  onJoin,
  onRetry,
  paletteActions,
  onRunPalette,
  shortcutsOpen,
  onCloseShortcuts,
  logText,
  onLoadLog,
}: OnboardingScreenProps): ReactElement {
  const daemonReady = snapshot.status === "open";
  const [busy, setBusy] = useState<"create" | "join" | null>(null);
  const [slow, setSlow] = useState(false);
  // A create or join that has not answered in 15 seconds is not lost,
  // but it is stuck enough to name: the daemon log below says why.
  useEffect(() => {
    if (busy === null) return;
    const timer = setTimeout(() => setSlow(true), 15_000);
    return () => clearTimeout(timer);
  }, [busy]);
  const failure = notice ?? snapshot.error;
  // A refusal ends the attempt: the buttons must wake up so the owner
  // can fix the code and try again without restarting the app.
  useEffect(() => {
    if (failure !== null) setBusy(null);
  }, [failure]);
  return (
    <div className="app app--onboarding">
      <header className="titlebar" data-tauri-drag-region>
        <div className="titlebar__brand" data-tauri-drag-region>
          <span className="titlebar__mark" aria-hidden="true" data-tauri-drag-region />
          <span className="titlebar__name" data-tauri-drag-region>
            Roan
          </span>
        </div>
      </header>

      <ConnectionBanner status={snapshot.status} reason={snapshot.error} issue={snapshot.connectionIssue} onRetry={onRetry} />
      <CommandPalette actions={paletteActions} onRun={onRunPalette} />
      <Shortcuts open={shortcutsOpen} onClose={onCloseShortcuts} />

      <main className="onboarding">
        <h1 className="onboarding__title">Start on this device</h1>
        <p className="onboarding__slogan">One agent, everywhere</p>
        <p className="onboarding__text">
          A chain is the conversation and everything around it. Create one here,
          or join one that already exists — joining takes the chain's history as
          your own. A laptop and a phone are enough: no server, no account.
          Next you pick a model, and you can add your other device whenever.
        </p>

        <button
          type="button"
          className="onboarding__primary"
          disabled={!daemonReady || busy !== null}
          onClick={() => {
            setBusy("create");
            setSlow(false);
            onCreate();
          }}
        >
          {busy === "create" ? "Creating your chain…" : "Create a new chain"}
        </button>
        <p className="onboarding__hint">
          First device? Create here. You will choose a model next, then invite
          your phone or laptop from Settings → Sync.
        </p>

        <div className="onboarding__sep" aria-hidden="true">
          or
        </div>

        <label className="onboarding__label" htmlFor="join-code">
          Join an existing chain
        </label>
        <div className="onboarding__row">
          <input
            id="join-code"
            className="onboarding__input"
            value={joinCode}
            placeholder="invite code from the other device"
            onChange={(event) => onJoinCodeChange(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
          <button
            type="button"
            className="onboarding__secondary"
            disabled={!daemonReady || busy !== null || joinCode.trim().length === 0}
            onClick={() => {
              setBusy("join");
              setSlow(false);
              onJoin();
            }}
          >
            {busy === "join" ? "Joining…" : "Join"}
          </button>
        </div>
        <p className="onboarding__hint">
          The invite code lives in Settings → Sync on the device that already
          has the chain. Keep both devices awake and reachable — the same
          Wi-Fi, or Tailscale when they are apart. School networks often block
          devices from reaching each other; if joining stalls there, try home
          Wi-Fi or Tailscale. Joining adopts the chain's model and key too, so
          there is nothing else to set up on this device.
        </p>

        {snapshot.invite !== null ? (
          <div className="onboarding__invite">
            <span className="onboarding__label">Code for the next device</span>
            <p className="onboarding__hint">
              Scan this with the other device, or paste the code there. It works once
              {snapshot.inviteExpiresAt === null
                ? "."
                : ` and expires at ${new Date(snapshot.inviteExpiresAt).toLocaleTimeString()}.`}{" "}
              Make a fresh one any time in Settings → Sync.
            </p>
            <QrCode text={snapshot.invite} label="QR code for the invite" />
            <code className="onboarding__code">{snapshot.invite}</code>
          </div>
        ) : null}

        {failure !== null ? (
          <>
            <p className="onboarding__error" role="alert">{failure}</p>
            <p className="onboarding__hint">{joinRecoveryHint(failure)}</p>
          </>
        ) : null}
        {slow && busy !== null ? (
          <p className="onboarding__hint" role="status">
            Still working after 15 seconds. Keep both devices awake and on the
            same network; if this does not finish, open the daemon log below —
            and you can safely try again, creating or joining twice does not
            make a second chain.
          </p>
        ) : null}

        <p className="onboarding__hint" role="status">
          {daemonReady
            ? "The daemon is running on this device."
            : "Waiting for the daemon on this device to answer — the buttons wake up when it does. If it never does, the log below says why."}
        </p>

        <details className="onboarding__daemon">
          <summary className="onboarding__label">Daemon log</summary>
          <button type="button" className="onboarding__secondary" onClick={onLoadLog}>
            Load log
          </button>
          {logText !== null ? <pre className="onboarding__code onboarding__log">{logText}</pre> : null}
        </details>
      </main>
    </div>
  );
}
