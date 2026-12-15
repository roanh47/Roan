/**
 * Pairing this browser with a daemon, once.
 *
 * A tailnet browser gets the page without the control token. Instead
 * of pasting the long-lived token into a link, the owner mints a
 * one-time code in Settings on an already-paired device and this
 * browser redeems it at `POST /pair` for the token, which then lives
 * in session storage like a pasted one. The code is stripped from the
 * address before redemption, so a refresh never replays it.
 */

/** The pairing code in the address, if the owner opened a pairing link. */
export function pairingCodeFromLocation(search: string): string | null {
  const code = new URLSearchParams(search).get("pair");
  return code !== null && code.trim().length > 0 ? code.trim() : null;
}

/** Remove `?pair=` from the address without reloading. */
export function stripPairingCode(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("pair")) return;
    params.delete("pair");
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      window.location.pathname + (query.length > 0 ? `?${query}` : "") + window.location.hash,
    );
  } catch {
    // A browser that refuses history edits still pairs; the code is
    // single-use, so the worst case is a dead code in the address.
  }
}

/**
 * Redeem a code against the daemon that served this page. Resolves
 * with the control token; rejects with the daemon's reason in words
 * the owner can act on.
 */
/** How long a pairing redemption may hang before it is named a timeout. */
export const PAIRING_TIMEOUT_MS = 10_000;

export async function redeemPairingCode(
  code: string,
  fetchImpl: typeof fetch = fetch,
  origin: string = window.location.origin,
  timeoutMs: number = PAIRING_TIMEOUT_MS,
): Promise<string> {
  let response: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    response = await fetchImpl(`${origin}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
      signal: controller.signal,
    });
  } catch (error: unknown) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(
        "pairing timed out; the other device did not answer. Keep it awake, check both devices are on the same Wi-Fi or Tailscale (school networks often block this), then make a fresh code and try again",
      );
    }
    throw new Error(
      "could not reach the daemon to pair; check the address, keep the other device awake, and try again",
    );
  } finally {
    clearTimeout(timer);
  }
  const body = (await response.json().catch(() => null)) as {
    ok?: boolean;
    controlToken?: string;
    error?: string;
  } | null;
  if (response.ok && body?.ok === true && typeof body.controlToken === "string") {
    return body.controlToken;
  }
  throw new Error(body?.error ?? "that pairing code is not valid");
}

/** The recovery beside a pairing failure, in the words of the failure. */
export function pairingRecoveryHint(error: string): string {
  const text = error.toLowerCase();
  if (text.includes("expired")) {
    return "Codes live five minutes and work once. Make a new one in Settings → Sync → Pair another browser on the other device, then enter it straight away.";
  }
  if (text.includes("too many")) {
    return "Pairing is paused after repeated failures. Wait five minutes, then make a fresh code on the other device.";
  }
  if (text.includes("timed out") || text.includes("could not reach")) {
    return "Both devices must be awake and able to reach each other — same Wi-Fi, or Tailscale. School networks often block device-to-device traffic; no server is needed on a network that allows it.";
  }
  return "Check the code's typing, or make a new code in Settings → Sync on the other device — a new code replaces the old one, so only the newest works.";
}
