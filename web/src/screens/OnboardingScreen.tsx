import type { ReactElement } from "react";
import type { ChainSnapshot } from "../chain.js";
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
          your own.
        </p>

        <button
          type="button"
          className="onboarding__primary"
          disabled={false}
          onClick={onCreate}
        >
          Create a new chain
        </button>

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
            placeholder="code from the other device"
            onChange={(event) => onJoinCodeChange(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
          <button
            type="button"
            className="onboarding__secondary"
            disabled={joinCode.trim().length === 0}
            onClick={onJoin}
          >
            Join
          </button>
        </div>

        {snapshot.invite !== null ? (
          <div className="onboarding__invite">
            <span className="onboarding__label">Code for the next device</span>
            <code className="onboarding__code">{snapshot.invite}</code>
          </div>
        ) : null}

        {snapshot.error !== null ? <p className="onboarding__error">{snapshot.error}</p> : null}
        {notice !== null ? <p className="onboarding__error">{notice}</p> : null}

        <p className="onboarding__hint">
          {snapshot.status === "open"
            ? "The daemon is running on this device."
            : "Create a chain to start, or join one with a code."}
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
