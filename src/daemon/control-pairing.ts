/**
 * One-time pairing codes for the control credential.
 *
 * A tailnet browser is served the UI without this device's control
 * token (see control-credential.ts) and used to need the 64-hex token
 * pasted into a link — a long-lived secret in a URL, a chat log, a
 * browser history. Pairing replaces that: from an authenticated
 * session the owner mints a short code, and the second browser
 * redeems it once, within minutes, for the token. The code is the
 * only thing that travels, and it is dead after one use or expiry.
 *
 * Rules that keep this from weakening auth:
 * - 80 bits of entropy (16 Crockford base32 characters), stored only
 *   as a SHA-256 hash, compared in constant time, never logged.
 * - One outstanding code per daemon: minting a new one kills the old.
 * - Five minutes to live, single use, and the code burns after ten
 *   failed redemptions from anywhere; each source address also gets
 *   its own failure budget, so guessing is rate-limited twice.
 * - Redemption answers with the token exactly once, over the same
 *   origin-checked HTTP surface; the token itself is unchanged and
 *   still never synced or put in the chain.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** Crockford base32: no I, L, O, U — nothing a human misreads aloud. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_CHARS = 16;
export const PAIRING_TTL_MS = 5 * 60_000;
const MAX_FAILURES_PER_SOURCE = 5;
const MAX_FAILURES_TOTAL = 10;
const FAILURE_WINDOW_MS = 5 * 60_000;

export interface PairingOffer {
  /** The code to show the owner, grouped for reading: XXXX-XXXX-XXXX-XXXX. */
  readonly code: string;
  readonly expiresAt: number;
}

export type RedeemResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "invalid" | "expired" | "rate-limited" | "none" };

interface Outstanding {
  readonly hash: Buffer;
  readonly expiresAt: number;
  failures: number;
}

function hashCode(normalized: string): Buffer {
  return createHash("sha256").update(normalized, "utf8").digest();
}

/** The code as typed or pasted, reduced to the alphabet or null. */
export function normalizePairingCode(raw: string): string | null {
  const cleaned = raw.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (cleaned.length !== CODE_CHARS) return null;
  for (const ch of cleaned) if (!ALPHABET.includes(ch)) return null;
  return cleaned;
}

export function formatPairingCode(normalized: string): string {
  return [0, 4, 8, 12].map((at) => normalized.slice(at, at + 4)).join("-");
}

export class ControlPairing {
  private outstanding: Outstanding | null = null;
  private readonly failuresBySource = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Mint a fresh code, killing any previous one. Authenticated callers only. */
  create(): PairingOffer {
    const bytes = randomBytes(10); // 80 bits, exactly 16 base32 chars
    let normalized = "";
    let bits = 0;
    let value = 0;
    for (const byte of bytes) {
      value = (value << 8) | byte;
      bits += 8;
      while (bits >= 5) {
        bits -= 5;
        normalized += ALPHABET[(value >>> bits) & 31];
      }
    }
    const expiresAt = this.now() + PAIRING_TTL_MS;
    this.outstanding = { hash: hashCode(normalized), expiresAt, failures: 0 };
    return { code: formatPairingCode(normalized), expiresAt };
  }

  /** Kill the outstanding code, if any. */
  cancel(): void {
    this.outstanding = null;
  }

  /** Whether a live code exists (for status, never the code itself). */
  pending(): boolean {
    return this.outstanding !== null && this.now() < this.outstanding.expiresAt;
  }

  /**
   * Redeem a presented code from one source address. Success consumes
   * the code; failure counts against the source and the code.
   */
  redeem(raw: string, source: string): RedeemResult {
    const at = this.now();
    if (this.rateLimited(source, at)) return { ok: false, reason: "rate-limited" };
    const outstanding = this.outstanding;
    if (outstanding === null) {
      this.recordFailure(source, at);
      return { ok: false, reason: "none" };
    }
    if (at >= outstanding.expiresAt) {
      this.outstanding = null;
      this.recordFailure(source, at);
      return { ok: false, reason: "expired" };
    }
    const normalized = normalizePairingCode(raw);
    // Hash and compare even for a malformed code, so the work done does
    // not tell a guesser whether the shape was right.
    const digest = hashCode(normalized ?? "");
    const matches = normalized !== null && timingSafeEqual(digest, outstanding.hash);
    if (!matches) {
      outstanding.failures += 1;
      this.recordFailure(source, at);
      if (outstanding.failures >= MAX_FAILURES_TOTAL) this.outstanding = null;
      return { ok: false, reason: "invalid" };
    }
    this.outstanding = null;
    this.failuresBySource.delete(source);
    return { ok: true };
  }

  private rateLimited(source: string, at: number): boolean {
    const recent = (this.failuresBySource.get(source) ?? []).filter(
      (when) => at - when < FAILURE_WINDOW_MS,
    );
    this.failuresBySource.set(source, recent);
    return recent.length >= MAX_FAILURES_PER_SOURCE;
  }

  private recordFailure(source: string, at: number): void {
    // Bound the map: sources are attacker-chosen addresses, and an entry
    // only matters inside its window. Sweep expired ones when it grows.
    if (this.failuresBySource.size > 1024) {
      for (const [key, times] of this.failuresBySource) {
        if (times.every((when) => at - when >= FAILURE_WINDOW_MS)) {
          this.failuresBySource.delete(key);
        }
      }
      if (this.failuresBySource.size > 4096) this.failuresBySource.clear();
    }
    const recent = (this.failuresBySource.get(source) ?? []).filter(
      (when) => at - when < FAILURE_WINDOW_MS,
    );
    recent.push(at);
    this.failuresBySource.set(source, recent);
  }
}
