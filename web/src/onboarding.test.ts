import { describe, expect, test } from "vitest";
import {
  joinRecoveryHint,
  noPeersHint,
  setupGuideVisible,
  setupSteps,
  type SetupFacts,
} from "./onboarding.js";

const FRESH: SetupFacts = {
  modelConfigured: false,
  setupGuideDismissed: false,
  nodeCount: 1,
  peerCount: 0,
  firstTurnDone: false,
  syncing: false,
};

describe("setup guide derivation", () => {
  test("a fresh chain owes model, device and first message", () => {
    const steps = setupSteps(FRESH);
    expect(steps.map((step) => [step.id, step.done])).toEqual([
      ["model", false],
      ["device", false],
      ["first-message", false],
    ]);
    expect(steps[1]?.optional).toBe(true);
    expect(steps[1]?.detail).toContain("School networks");
    expect(steps[1]?.detail).toContain("No always-on server");
    expect(setupGuideVisible(FRESH)).toBe(true);
  });

  test("steps tick from synced facts, not from clicks", () => {
    const joined: SetupFacts = {
      ...FRESH,
      modelConfigured: true,
      nodeCount: 2,
      peerCount: 1,
    };
    expect(setupSteps(joined).map((step) => step.done)).toEqual([true, true, false]);
    expect(setupGuideVisible({ ...joined, firstTurnDone: true })).toBe(false);
  });

  test("dismissal hides it; unknown model state never flashes it", () => {
    expect(setupGuideVisible({ ...FRESH, setupGuideDismissed: true })).toBe(false);
    expect(setupGuideVisible({ ...FRESH, modelConfigured: undefined })).toBe(false);
    // A failed first turn (no answer yet) keeps the guide: setup is not done.
    expect(setupGuideVisible({ ...FRESH, modelConfigured: true })).toBe(true);
  });

  test("a joining device is told it is catching up", () => {
    const steps = setupSteps({ ...FRESH, modelConfigured: true, syncing: true });
    expect(steps[2]?.detail).toContain("catching up");
  });
});

describe("join recovery", () => {
  test("each refusal names its fix", () => {
    expect(joinRecoveryHint("this is not a Roan invite code")).toContain("whole invite code");
    expect(joinRecoveryHint("invite code has no address")).toContain("Settings → Sync");
    expect(joinRecoveryHint("this invite code is from another version of Roan")).toContain(
      "same version",
    );
    expect(joinRecoveryHint("This device is already on another chain.")).toContain("Leave");
    expect(joinRecoveryHint("something else")).toContain("Tailscale");
    expect(joinRecoveryHint("something else")).toContain("no server is needed");
  });
});

describe("no peers", () => {
  test("single device, unreachable peer, and live peer read differently", () => {
    expect(noPeersHint(1, 0)).toContain("Only this device");
    expect(noPeersHint(2, 0)).toContain("keeps working on this device");
    expect(noPeersHint(2, 1)).toBeNull();
  });
});
