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
export async function redeemPairingCode(
  code: string,
  fetchImpl: typeof fetch = fetch,
  origin: string = window.location.origin,
): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(`${origin}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
  } catch {
    throw new Error("could not reach the daemon to pair; check the address and try again");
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
