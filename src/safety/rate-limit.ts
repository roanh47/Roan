/**
 * Per-tool token bucket as pure data plus one stateful closure.
 *
 * Nothing here schedules a timer or reads the clock: every `take` receives
 * `nowMs` from the caller, who owns the clock. Buckets are created lazily per
 * tool name and start full, so a quiet tool never spends its budget before it
 * is first used.
 *
 * The budget is `limit` calls per `windowSeconds`, bursting to `burst`.
 * Credits are kept scaled (1 token = one window in milliseconds, in units)
 * because the refill rate is then exactly `limit` units per millisecond.
 * With integer values that makes the arithmetic exact, with no
 * floating-point epsilon needed. The legacy `{ perMinute, burst }` shape is
 * the same budget with a 60-second window.
 *
 * `configure` swaps the budget live — the Settings knob — without resetting
 * buckets: a tool that already spent its budget does not get a fresh one
 * because the owner moved the limit.
 */

/** Inclusive bounds for `perMinute`. */
export const MIN_PER_MINUTE = 1;
export const MAX_PER_MINUTE = 6_000;
/** Inclusive bounds for `burst`. */
export const MIN_BURST = 1;
export const MAX_BURST = 1_000;

/** Inclusive bounds for `limit` (calls per window). */
export const MIN_LIMIT = 1;
export const MAX_LIMIT = 100_000;
/** Inclusive bounds for `windowSeconds`. */
export const MIN_WINDOW_SECONDS = 1;
export const MAX_WINDOW_SECONDS = 86_400;

export interface RateLimitConfig {
  /** Calls allowed per window. */
  limit: number;
  /** The window those calls refill over, in seconds. */
  windowSeconds: number;
  burst: number;
  /** Derived: `limit` scaled to a minute, for display and legacy callers. */
  perMinute: number;
}

/** The owner-facing shape stored in Settings. */
export interface ToolRateLimitSettings {
  readonly limit: number;
  readonly windowSeconds: number;
  readonly burst: number;
}

export const DEFAULT_TOOL_RATE_LIMIT: ToolRateLimitSettings = Object.freeze({
  limit: 300,
  windowSeconds: 60,
  burst: 60,
});

/** Parses an untrusted settings value; nonsense falls back to the default. */
export function parseToolRateLimit(raw: unknown): ToolRateLimitSettings {
  try {
    const config = clampRateLimitConfig(raw);
    return { limit: config.limit, windowSeconds: config.windowSeconds, burst: config.burst };
  } catch {
    return DEFAULT_TOOL_RATE_LIMIT;
  }
}

export interface TakeResult {
  /** True when a token was taken and the call may proceed. */
  ok: boolean;
  /** 0 when `ok`, otherwise the whole milliseconds until one token exists. */
  waitMs: number;
  /** Whole tokens left in this tool's bucket after the call. */
  remaining: number;
}

export interface Limiter {
  /** Configured values, already clamped into the supported range. */
  readonly limit: number;
  readonly windowSeconds: number;
  readonly perMinute: number;
  readonly burst: number;
  /** Takes one token for `tool` at `nowMs`, or reports how long to wait. */
  take(tool: string, nowMs: number): TakeResult;
  /**
   * Swaps the budget live. Buckets keep their spent share (credits are
   * rescaled, then clamped to the new burst); an unchanged config is a
   * no-op, so callers may re-apply the setting before every turn.
   */
  configure(config: unknown): void;
  /** Policy lines for this limiter; same output as `describeLimiter`. */
  describeLimiter(): string[];
}

interface Bucket {
  /** Tokens left, scaled by the window length in milliseconds. */
  credits: number;
  /** Time the credits were last brought up to date. */
  updatedAtMs: number;
}

/** Renders an unknown value for an error message without throwing itself. */
function describe(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return String(value);
  }
  if (typeof value === "bigint") return `${String(value)}n`;
  if (typeof value === "undefined") return "undefined";
  if (typeof value === "symbol") return "symbol";
  if (typeof value === "function") return "function";
  return Array.isArray(value) ? "array" : "object";
}

/**
 * Reads a numeric config field. A wrong type, a non-finite number or a
 * negative number throws an `Error` naming the field and its value; values
 * above `max` are clamped by the caller.
 */
function readAmount(record: Record<string, unknown>, field: string): number {
  const value = record[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(
      `rate limit config ${field}: expected a finite number, got ${describe(value)}`,
    );
  }
  if (value < 0) {
    throw new Error(`rate limit config ${field}: must not be negative, got ${String(value)}`);
  }
  return value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Validates a caller-supplied config and clamps it into range. Accepts the
 * settings shape `{ limit, windowSeconds, burst }` and the legacy
 * `{ perMinute, burst }` (a 60-second window). A wrong type, a non-finite
 * number or a negative number throws with the bad field named; an
 * out-of-range number is clamped rather than rejected.
 */
export function clampRateLimitConfig(input: unknown): RateLimitConfig {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error(`rate limit config: expected an object, got ${describe(input)}`);
  }
  const record = input as Record<string, unknown>;
  const burst = clamp(Math.floor(readAmount(record, "burst")), MIN_BURST, MAX_BURST);
  if (record["limit"] !== undefined || record["windowSeconds"] !== undefined) {
    const limit = clamp(Math.floor(readAmount(record, "limit")), MIN_LIMIT, MAX_LIMIT);
    const windowSeconds = clamp(
      Math.floor(readAmount(record, "windowSeconds")),
      MIN_WINDOW_SECONDS,
      MAX_WINDOW_SECONDS,
    );
    return { limit, windowSeconds, burst, perMinute: (limit * 60) / windowSeconds };
  }
  const perMinute = clamp(readAmount(record, "perMinute"), MIN_PER_MINUTE, MAX_PER_MINUTE);
  return { limit: perMinute, windowSeconds: 60, burst, perMinute };
}

function readTool(tool: unknown): string {
  if (typeof tool !== "string" || tool.length === 0) {
    throw new Error(`rate limit tool: expected a non-empty string, got ${describe(tool)}`);
  }
  return tool;
}

function readNow(nowMs: unknown): number {
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) {
    throw new Error(`rate limit nowMs: expected a finite number, got ${describe(nowMs)}`);
  }
  return nowMs;
}

function formatMs(value: number): string {
  return String(Math.round(value * 1_000) / 1_000);
}

/** Short policy lines for a limiter. */
export function describeLimiter(limiter: Limiter): string[] {
  return [
    `Limit: ${String(limiter.limit)} calls per ${String(limiter.windowSeconds)}s per tool, burst of ${String(limiter.burst)}.`,
    `Recovery: one token per ${formatMs((limiter.windowSeconds * 1000) / limiter.limit)} ms.`,
    "Buckets: one per tool, created lazily and full right away.",
    "Clock: the time is always passed in; this limiter sets no timers itself.",
  ];
}

/**
 * Builds a limiter with one lazily created bucket per tool name.
 *
 * The config is validated and clamped once, up front. `take` never mutates
 * anything outside this limiter and never consults the real clock.
 */
export function createLimiter(config: unknown): Limiter {
  let current = clampRateLimitConfig(config);
  const buckets = new Map<string, Bucket>();
  const unitsPerToken = (): number => current.windowSeconds * 1000;
  const capacity = (): number => current.burst * unitsPerToken();

  function bucketFor(tool: string, nowMs: number): Bucket {
    const existing = buckets.get(tool);
    if (existing !== undefined) return existing;
    const fresh: Bucket = { credits: capacity(), updatedAtMs: nowMs };
    buckets.set(tool, fresh);
    return fresh;
  }

  const limiter: Limiter = {
    get limit() {
      return current.limit;
    },
    get windowSeconds() {
      return current.windowSeconds;
    },
    get perMinute() {
      return current.perMinute;
    },
    get burst() {
      return current.burst;
    },
    configure(next: unknown): void {
      const parsed = clampRateLimitConfig(next);
      if (
        parsed.limit === current.limit &&
        parsed.windowSeconds === current.windowSeconds &&
        parsed.burst === current.burst
      ) {
        return;
      }
      // Rescale each bucket's remaining share into the new unit, clamped to
      // the new burst: lowering the limit bites at once, raising it does
      // not hand back more than the new burst.
      const oldUnits = unitsPerToken();
      current = parsed;
      const newUnits = unitsPerToken();
      for (const bucket of buckets.values()) {
        bucket.credits = Math.min(capacity(), (bucket.credits / oldUnits) * newUnits);
      }
    },
    take(tool: string, nowMs: number): TakeResult {
      const name = readTool(tool);
      const at = readNow(nowMs);
      const bucket = bucketFor(name, at);
      const units = unitsPerToken();

      const elapsed = at - bucket.updatedAtMs;
      if (elapsed > 0) {
        // Refill is proportional to elapsed time, capped at a full bucket.
        bucket.credits = Math.min(capacity(), bucket.credits + elapsed * current.limit);
        bucket.updatedAtMs = at;
      }

      if (bucket.credits >= units) {
        bucket.credits -= units;
        return { ok: true, waitMs: 0, remaining: Math.floor(bucket.credits / units) };
      }

      const missingCredits = units - bucket.credits;
      return { ok: false, waitMs: Math.ceil(missingCredits / current.limit), remaining: 0 };
    },
    describeLimiter(): string[] {
      return describeLimiter(limiter);
    },
  };

  return limiter;
}
