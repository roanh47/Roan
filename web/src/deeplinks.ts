import { parseDeepLink } from "../../src/deeplink.js";
import { parseJoinLink } from "../../src/mobile/deeplink.js";

/**
 * A link the app can act on, already validated. The OS hands `roan://`
 * links to the shell (argv on Windows/Linux, an opened-url event on macOS,
 * an intent on Android), and the shell forwards the raw string here; the
 * web shell also accepts one from the URL (`?link=roan://…` or
 * `#roan://…`): that is how a QR code, a note or a test can open a
 * conversation, a settings page or a chat draft.
 *
 * Join links carry a secret and an expiry, so they are parsed by the mobile
 * module's rules and only ever pre-fill the onboarding box; an expired one is
 * refused with the reason instead of a dead join.
 */
export type AppLink =
  | { readonly kind: "settings"; readonly page: string }
  | { readonly kind: "session"; readonly session: string }
  | { readonly kind: "chat"; readonly text: string; readonly session?: string }
  | { readonly kind: "join"; readonly code: string }
  | { readonly kind: "invalid"; readonly reason: string };

/** One raw `roan://…` string from the OS, validated, or the refusal. */
export function linkFromRaw(raw: string, now = Date.now()): AppLink {
  const text = raw.trim();
  if (text.startsWith("roan://join")) {
    try {
      const join = parseJoinLink(text);
      if (join.expiresAt.getTime() < now) {
        return { kind: "invalid", reason: "that join link has expired; ask the other device for a new code" };
      }
      return { kind: "join", code: join.code };
    } catch (error) {
      return { kind: "invalid", reason: error instanceof Error ? error.message : "that is not a valid join link" };
    }
  }
  const parsed = parseDeepLink(text);
  if (!parsed.ok) return { kind: "invalid", reason: parsed.error };
  switch (parsed.link.kind) {
    case "settings":
      return { kind: "settings", page: parsed.link.params.page };
    case "session":
      return { kind: "session", session: parsed.link.params.id };
    case "chat":
      return {
        kind: "chat",
        text: parsed.link.params.text,
        ...(parsed.link.params.session !== undefined ? { session: parsed.link.params.session } : {}),
      };
  }
}

/** The first supported link in the address, or null when there is none. */
export function linkFromLocation(search: string, hash: string, now = Date.now()): AppLink | null {
  const candidates: string[] = [];
  const trimmedHash = hash.trim();
  if (trimmedHash.startsWith("#roan://")) {
    candidates.push(decodeURIComponent(trimmedHash.slice(1)));
  }
  const params = new URLSearchParams(search);
  for (const key of ["link", "deeplink"]) {
    const value = params.get(key);
    if (value !== null && value.trim().length > 0) candidates.push(value.trim());
  }
  const raw = candidates[0];
  if (raw === undefined) return null;
  return linkFromRaw(raw, now);
}
