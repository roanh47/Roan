/**
 * First-run setup, derived from real state — never a wizard that can
 * disagree with the chain. The three steps a classmate with a laptop
 * and a phone (and no server) walks: pick a model, optionally add the
 * second device, send the first message. Each step is done when the
 * state says so, on every device, because the state itself is synced.
 */

export interface SetupFacts {
  /** Undefined until the daemon's first state frame says. */
  readonly modelConfigured: boolean | undefined;
  readonly setupGuideDismissed: boolean;
  /** Devices announced in this chain, this one included. */
  readonly nodeCount: number;
  /** Peers connected right now. */
  readonly peerCount: number;
  /** An assistant answer exists somewhere in the chain. */
  readonly firstTurnDone: boolean;
  /** The chain was joined but has not caught up to the invite's head. */
  readonly syncing: boolean;
}

export interface SetupStep {
  readonly id: "model" | "device" | "first-message";
  readonly title: string;
  readonly detail: string;
  readonly done: boolean;
  readonly optional: boolean;
}

export function setupSteps(facts: SetupFacts): readonly SetupStep[] {
  return [
    {
      id: "model",
      title: "Pick a model and paste its key",
      detail:
        "Roan answers with a model you choose. The key is stored in your chain, so every device you add can answer too — there is no Roan account and no server in between.",
      done: facts.modelConfigured === true,
      optional: false,
    },
    {
      id: "device",
      title: "Add your other device",
      detail:
        "Install Roan on your phone or laptop, then join with the invite code from Settings → Sync here. Both devices need to be awake and able to reach each other — the same Wi-Fi, or Tailscale when they are apart. School networks often block device-to-device traffic; if joining stalls there, try home Wi-Fi or Tailscale — Settings → Tailscale & school networks checks this device and walks through the setup. No always-on server is needed: each device holds the whole conversation and syncs when both are awake.",
      done: facts.nodeCount > 1 || facts.peerCount > 0,
      optional: true,
    },
    {
      id: "first-message",
      title: "Send your first message",
      detail: facts.syncing
        ? "This device is still catching up with the chain it joined. The history appears here as it arrives; you can type now and the answer runs on this device."
        : "Type below. The turn runs on this device, with the model you picked.",
      done: facts.firstTurnDone,
      optional: false,
    },
  ];
}

/**
 * The guide shows until the first answer lands or the owner dismisses
 * it (synced). An existing chain with answers never sees it; a fresh
 * chain whose first turn failed keeps it, because setup is not done.
 */
export function setupGuideVisible(facts: SetupFacts): boolean {
  if (facts.setupGuideDismissed) return false;
  if (facts.modelConfigured === undefined) return false;
  return !facts.firstTurnDone;
}

/**
 * What to do about a refused or stalled join, in the words of the
 * failure. The daemon's message stays; this is the recovery beside it.
 */
export function joinRecoveryHint(error: string): string {
  const text = error.toLowerCase();
  if (text.includes("not a roan invite code") || text.includes("invite code has no")) {
    return "Copy the whole invite code from Settings → Sync on the device that already has the chain — it is one long line, and a missing piece makes it unreadable.";
  }
  if (text.includes("another version")) {
    return "Update Roan on both devices to the same version, then make a fresh invite code on the other device and join again.";
  }
  if (text.includes("already on another chain")) {
    return "This device belongs to a different chain. Leaving it (Settings → Sync → Leave this chain) archives its history on this device; then join with the code again.";
  }
  return "Check both devices are awake, on the same Wi-Fi or both signed in to Tailscale, then try again. School networks often block devices from reaching each other — home Wi-Fi or Tailscale usually works, and no server is needed either way.";
}

/** The no-peers line for a chain that only this device is on so far. */
export function noPeersHint(nodeCount: number, peerCount: number): string | null {
  if (peerCount > 0) return null;
  if (nodeCount > 1) {
    return "No other device is reachable right now. Roan keeps working on this device and syncs when the other one is awake and reachable — same Wi-Fi, or Tailscale. Nothing needs a server.";
  }
  return "Only this device is in the chain so far. Add your phone or laptop from Settings → Sync when you are ready; until then everything still works here.";
}
