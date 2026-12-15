// @vitest-environment jsdom

/**
 * The first-run surfaces against fake state: the setup checklist ticks
 * from facts and routes its buttons, and the onboarding screen gates
 * create/join on a live daemon and recovers from a refused join.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChainSnapshot } from "../chain.js";
import type { SetupFacts } from "../onboarding.js";
import { OnboardingScreen } from "../screens/OnboardingScreen.js";
import { SetupGuide } from "./SetupGuide.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes(label),
  );
  if (found === undefined) throw new Error(`no button "${label}"`);
  return found;
}

const FRESH: SetupFacts = {
  modelConfigured: false,
  setupGuideDismissed: false,
  nodeCount: 1,
  peerCount: 0,
  firstTurnDone: false,
  syncing: false,
};

describe("SetupGuide", () => {
  it("shows the three steps and routes model, invite and dismiss", async () => {
    const onSetupModel = vi.fn();
    const onInviteDevice = vi.fn();
    const onDismiss = vi.fn();
    await act(async () => {
      root.render(
        <SetupGuide
          facts={FRESH}
          onSetupModel={onSetupModel}
          onInviteDevice={onInviteDevice}
          onDismiss={onDismiss}
        />,
      );
    });
    expect(container.textContent).toContain("Pick a model and paste its key");
    expect(container.textContent).toContain("Add your other device");
    expect(container.textContent).toContain("Send your first message");
    expect(container.textContent).toContain("no server, no account");
    await act(async () => button("Choose a model").click());
    await act(async () => button("Invite a device").click());
    await act(async () => button("Dismiss").click());
    expect(onSetupModel).toHaveBeenCalledTimes(1);
    expect(onInviteDevice).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("a configured model and a second device tick their steps shut", async () => {
    await act(async () => {
      root.render(
        <SetupGuide
          facts={{ ...FRESH, modelConfigured: true, nodeCount: 2, peerCount: 1 }}
          onSetupModel={vi.fn()}
          onInviteDevice={vi.fn()}
          onDismiss={vi.fn()}
        />,
      );
    });
    expect(container.querySelectorAll(".setupguide__step--done")).toHaveLength(2);
    expect(container.textContent).not.toContain("Choose a model");
    expect(container.textContent).not.toContain("Invite a device");
  });
});

function snapshot(over: Partial<ChainSnapshot>): ChainSnapshot {
  const base: ChainSnapshot = {
    status: "open",
    chain: null,
    node: "laptop",
    peer: null,
    events: [],
    pending: [],
    lastSeq: 0,
    error: null,
    connectionIssue: null,
    theme: "system",
    fontSize: "normal",
    accent: "green",
    permissionMode: "open",
    keybindings: {},
    setupGuideDismissed: false,
    invite: null,
    inviteExpiresAt: null,
    invites: [],
    revokedNodes: [],
    selfRevoked: false,
    sessions: [],
    archivedSessions: [],
    activeSession: null,
    peers: [],
    nodes: [],
    ask: null,
    jobsFinished: null,
    notify: null,
    queued: null,
    stream: null,
  };
  return { ...base, ...over, keybindings: over.keybindings ?? {} };
}

describe("OnboardingScreen", () => {
  it("gates create and join on a live daemon and explains the wait", async () => {
    await act(async () => {
      root.render(
        <OnboardingScreen
          snapshot={snapshot({ status: "connecting" })}
          notice={null}
          joinCode="some-code"
          onJoinCodeChange={vi.fn()}
          onCreate={vi.fn()}
          onJoin={vi.fn()}
          onRetry={vi.fn()}
          paletteActions={[]}
          onRunPalette={vi.fn()}
          shortcutsOpen={false}
          onCloseShortcuts={vi.fn()}
          logText={null}
          onLoadLog={vi.fn()}
        />,
      );
    });
    expect(button("Create a new chain").disabled).toBe(true);
    expect(button("Join").disabled).toBe(true);
    expect(container.textContent).toContain("Waiting for the daemon");
    expect(container.textContent).toContain("School networks often block");
  });

  it("a refused join shows the recovery and re-enables Join", async () => {
    const onJoin = vi.fn();
    const props = {
      snapshot: snapshot({}),
      joinCode: "bad-code",
      onJoinCodeChange: vi.fn(),
      onCreate: vi.fn(),
      onJoin,
      onRetry: vi.fn(),
      paletteActions: [],
      onRunPalette: vi.fn(),
      shortcutsOpen: false,
      onCloseShortcuts: vi.fn(),
      logText: null,
      onLoadLog: vi.fn(),
    };
    await act(async () => {
      root.render(<OnboardingScreen {...props} notice={null} />);
    });
    await act(async () => button("Join").click());
    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(button("Joining").disabled).toBe(true);
    await act(async () => {
      root.render(<OnboardingScreen {...props} notice="this is not a Roan invite code" />);
    });
    expect(container.textContent).toContain("this is not a Roan invite code");
    expect(container.textContent).toContain("whole invite code");
    expect(button("Join").disabled).toBe(false);
  });
});
