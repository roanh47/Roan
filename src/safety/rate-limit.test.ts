import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_BURST,
  MAX_PER_MINUTE,
  MIN_BURST,
  MIN_PER_MINUTE,
  clampRateLimitConfig,
  createLimiter,
  describeLimiter,
  type Limiter,
} from "./rate-limit.js";

/** A fixed time; the limiter itself never reads the clock. */
const T0 = 1_000_000;

describe("createLimiter", () => {
  it("gives a full burst first and refuses afterwards", () => {
    const limiter = createLimiter({ perMinute: 60, burst: 3 });

    assert.deepEqual(limiter.take("search", T0), { ok: true, waitMs: 0, remaining: 2 });
    assert.deepEqual(limiter.take("search", T0), { ok: true, waitMs: 0, remaining: 1 });
    assert.deepEqual(limiter.take("search", T0), { ok: true, waitMs: 0, remaining: 0 });
    assert.deepEqual(limiter.take("search", T0), { ok: false, waitMs: 1_000, remaining: 0 });
  });

  it("says how long to wait until one token is free again", () => {
    const limiter = createLimiter({ perMinute: 60, burst: 1 });
    assert.equal(limiter.take("fetch", T0).ok, true);
    // 60 per minute is exactly one token per 1000 ms.
    assert.deepEqual(limiter.take("fetch", T0 + 1), { ok: false, waitMs: 999, remaining: 0 });
    assert.deepEqual(limiter.take("fetch", T0 + 999), { ok: false, waitMs: 1, remaining: 0 });
    assert.deepEqual(limiter.take("fetch", T0 + 1_000), { ok: true, waitMs: 0, remaining: 0 });
  });

  it("refills after time has passed, not before", () => {
    const limiter = createLimiter({ perMinute: 120, burst: 2 });
    assert.equal(limiter.take("db", T0).ok, true);
    assert.equal(limiter.take("db", T0).ok, true);
    // 120 per minute = one token per 500 ms.
    assert.deepEqual(limiter.take("db", T0 + 499), { ok: false, waitMs: 1, remaining: 0 });
    assert.deepEqual(limiter.take("db", T0 + 500), { ok: true, waitMs: 0, remaining: 0 });
    assert.equal(limiter.take("db", T0 + 500).ok, false);
    assert.equal(limiter.take("db", T0 + 1_000).ok, true);
  });

  it("keeps buckets separate per tool name", () => {
    const limiter = createLimiter({ perMinute: 60, burst: 2 });
    assert.equal(limiter.take("alpha", T0).ok, true);
    assert.equal(limiter.take("alpha", T0).ok, true);
    assert.equal(limiter.take("alpha", T0).ok, false);
    // A different tool has its own fresh bucket.
    assert.deepEqual(limiter.take("beta", T0), { ok: true, waitMs: 0, remaining: 1 });
    assert.deepEqual(limiter.take("beta", T0), { ok: true, waitMs: 0, remaining: 0 });
    assert.equal(limiter.take("beta", T0).ok, false);
    // And alpha stays empty.
    assert.equal(limiter.take("alpha", T0).ok, false);
  });

  it("creates a bucket lazily and starts it full", () => {
    const limiter = createLimiter({ perMinute: 60, burst: 2 });
    // First use much later: the bucket has not saved up anything while idle
    // and has lost nothing either; it simply starts full.
    assert.deepEqual(limiter.take("late", T0 + 86_400_000), {
      ok: true,
      waitMs: 0,
      remaining: 1,
    });
  });

  it("does not save up past a full bucket", () => {
    const limiter = createLimiter({ perMinute: 60, burst: 2 });
    assert.equal(limiter.take("cache", T0).ok, true);
    assert.equal(limiter.take("cache", T0).ok, true);
    // An hour later the bucket is full (2), not 62.
    assert.deepEqual(limiter.take("cache", T0 + 3_600_000), {
      ok: true,
      waitMs: 0,
      remaining: 1,
    });
    assert.equal(limiter.take("cache", T0 + 3_600_000).ok, true);
    assert.equal(limiter.take("cache", T0 + 3_600_000).ok, false);
  });

  it("gives no tokens when the time runs backwards", () => {
    const limiter = createLimiter({ perMinute: 60, burst: 1 });
    assert.equal(limiter.take("skew", T0).ok, true);
    // Clock skew: now lies before the previous call.
    assert.equal(limiter.take("skew", T0 - 5_000).ok, false);
    assert.equal(limiter.take("skew", T0 + 999).ok, false);
    assert.equal(limiter.take("skew", T0 + 1_000).ok, true);
  });

  it("rejects an empty or non-textual tool name, with the field name", () => {
    const limiter = createLimiter({ perMinute: 60, burst: 1 });
    assert.throws(() => limiter.take("", T0), /rate limit tool/);
    assert.throws(() => limiter.take(42 as unknown as string, T0), /rate limit tool: .*42/);
    assert.throws(() => limiter.take("x", Number.NaN), /rate limit nowMs/);
    assert.throws(() => limiter.take("x", Number.POSITIVE_INFINITY), /rate limit nowMs/);
  });

  it("works with a limiter at the upper bound", () => {
    const limiter = createLimiter({ perMinute: MAX_PER_MINUTE, burst: MAX_BURST });
    assert.equal(limiter.perMinute, MAX_PER_MINUTE);
    assert.equal(limiter.burst, MAX_BURST);
    for (let i = 0; i < MAX_BURST; i += 1) {
      assert.equal(limiter.take("bulk", T0).ok, true);
    }
    assert.equal(limiter.take("bulk", T0).ok, false);
    // 6000 per minute = one token per 10 ms.
    assert.equal(limiter.take("bulk", T0).waitMs, 10);
    assert.equal(limiter.take("bulk", T0 + 10).ok, true);
  });
});

describe("clampRateLimitConfig", () => {
  it("leaves a config within the limits untouched", () => {
    assert.deepEqual(clampRateLimitConfig({ perMinute: 60, burst: 10 }), {
      limit: 60,
      windowSeconds: 60,
      perMinute: 60,
      burst: 10,
    });
  });

  it("clamps perMinute to 1..6000", () => {
    assert.equal(clampRateLimitConfig({ perMinute: 0, burst: 1 }).perMinute, MIN_PER_MINUTE);
    assert.equal(clampRateLimitConfig({ perMinute: 0.5, burst: 1 }).perMinute, MIN_PER_MINUTE);
    assert.equal(clampRateLimitConfig({ perMinute: 1, burst: 1 }).perMinute, MIN_PER_MINUTE);
    assert.equal(clampRateLimitConfig({ perMinute: 6_000, burst: 1 }).perMinute, MAX_PER_MINUTE);
    assert.equal(clampRateLimitConfig({ perMinute: 6_001, burst: 1 }).perMinute, MAX_PER_MINUTE);
    assert.equal(clampRateLimitConfig({ perMinute: 1e9, burst: 1 }).perMinute, MAX_PER_MINUTE);
  });

  it("clamps burst to 1..1000", () => {
    assert.equal(clampRateLimitConfig({ perMinute: 60, burst: 0 }).burst, MIN_BURST);
    assert.equal(clampRateLimitConfig({ perMinute: 60, burst: 1 }).burst, MIN_BURST);
    assert.equal(clampRateLimitConfig({ perMinute: 60, burst: 1_000 }).burst, MAX_BURST);
    assert.equal(clampRateLimitConfig({ perMinute: 60, burst: 1_001 }).burst, MAX_BURST);
    assert.equal(clampRateLimitConfig({ perMinute: 60, burst: 99_999 }).burst, MAX_BURST);
  });

  it("shows the clamped values in the behaviour", () => {
    // perMinute 0 becomes 1: one token per 60_000 ms.
    const slow = createLimiter({ perMinute: 0, burst: 1 });
    assert.equal(slow.take("x", T0).ok, true);
    assert.equal(slow.take("x", T0).waitMs, 60_000);

    // A huge perMinute becomes 6000: one token per 10 ms.
    const fast = createLimiter({ perMinute: 100_000, burst: 2 });
    assert.equal(fast.perMinute, MAX_PER_MINUTE);
    assert.equal(fast.take("x", T0).ok, true);
    assert.equal(fast.take("x", T0).ok, true);
    assert.equal(fast.take("x", T0).waitMs, 10);

    // burst 0 becomes 1: after one token the bucket is empty.
    const single = createLimiter({ perMinute: 60, burst: 0 });
    assert.equal(single.burst, MIN_BURST);
    assert.equal(single.take("x", T0).ok, true);
    assert.equal(single.take("x", T0).ok, false);
  });

  it("rejects a negative value and includes the field name", () => {
    assert.throws(
      () => clampRateLimitConfig({ perMinute: -1, burst: 1 }),
      /perMinute: must not be negative, got -1/,
    );
    assert.throws(
      () => clampRateLimitConfig({ perMinute: 60, burst: -10 }),
      /burst: must not be negative, got -10/,
    );
  });

  it("rejects non-finite and non-numeric values, with field and value", () => {
    assert.throws(
      () => clampRateLimitConfig({ perMinute: Number.NaN, burst: 1 }),
      /perMinute: .*NaN/,
    );
    assert.throws(
      () => clampRateLimitConfig({ perMinute: Number.POSITIVE_INFINITY, burst: 1 }),
      /perMinute: .*Infinity/,
    );
    assert.throws(
      () => clampRateLimitConfig({ perMinute: 60, burst: Number.NEGATIVE_INFINITY }),
      /burst: .*-Infinity/,
    );
    assert.throws(() => clampRateLimitConfig({ perMinute: "60", burst: 1 }), /perMinute/);
    assert.throws(() => clampRateLimitConfig({ perMinute: "60", burst: 1 }), /"60"/);
    assert.throws(() => clampRateLimitConfig({ perMinute: 60, burst: null }), /burst: .*null/);
    assert.throws(() => clampRateLimitConfig({ perMinute: 60 }), /burst: .*undefined/);
    assert.throws(() => clampRateLimitConfig({ burst: 1 }), /perMinute: .*undefined/);
  });

  it("rejects input that is not an object", () => {
    for (const bad of [null, undefined, 42, "config", true, [1, 2]] as unknown[]) {
      assert.throws(() => clampRateLimitConfig(bad), /rate limit config: expected an object/);
    }
    assert.throws(() => createLimiter(null as unknown), /expected an object/);
  });
});

describe("describeLimiter", () => {
  it("gives short English policy lines", () => {
    const limiter: Limiter = createLimiter({ perMinute: 60, burst: 5 });
    const lines = describeLimiter(limiter);

    assert.ok(lines.length >= 2);
    for (const line of lines) {
      assert.equal(typeof line, "string");
      assert.ok(line.length > 0);
      assert.ok(!line.includes("\n"));
    }
    const text = lines.join("\n");
    assert.match(text, /60/);
    assert.match(text, /milliseconds|ms/);
    assert.match(text, /calls per 60s/);
  });

  it("names the recovery interval that goes with perMinute", () => {
    assert.match(describeLimiter(createLimiter({ perMinute: 120, burst: 1 })).join("\n"), /500/);
    assert.match(describeLimiter(createLimiter({ perMinute: 1, burst: 1 })).join("\n"), /60000/);
  });

  it("is also available as a method on the limiter", () => {
    const limiter = createLimiter({ perMinute: 30, burst: 2 });
    assert.deepEqual(limiter.describeLimiter(), describeLimiter(limiter));
  });
});

describe("limit/window shape and live configure", () => {
  it("refills limit calls over the window", () => {
    const limiter = createLimiter({ limit: 2, windowSeconds: 10, burst: 2 });
    assert.equal(limiter.limit, 2);
    assert.equal(limiter.windowSeconds, 10);
    assert.equal(limiter.take("tool", T0).ok, true);
    assert.equal(limiter.take("tool", T0).ok, true);
    const refused = limiter.take("tool", T0);
    assert.equal(refused.ok, false);
    assert.equal(refused.waitMs, 5_000);
    assert.equal(limiter.take("tool", T0 + 5_000).ok, true);
  });

  it("configure swaps the budget live without resetting spent buckets", () => {
    const limiter = createLimiter({ limit: 300, windowSeconds: 60, burst: 60 });
    for (let i = 0; i < 60; i++) assert.equal(limiter.take("tool", T0).ok, true);
    assert.equal(limiter.take("tool", T0).ok, false);
    // Raising the burst does not hand back a fresh bucket beyond the share
    // already spent: credits were 0, so the next call still waits.
    limiter.configure({ limit: 300, windowSeconds: 60, burst: 120 });
    assert.equal(limiter.burst, 120);
    assert.equal(limiter.take("tool", T0).ok, false);
    // Lowering the limit bites at once on a fresh tool too.
    limiter.configure({ limit: 1, windowSeconds: 60, burst: 1 });
    assert.equal(limiter.take("other", T0).ok, true);
    assert.equal(limiter.take("other", T0).ok, false);
    // Re-applying the same setting is a no-op.
    limiter.configure({ limit: 1, windowSeconds: 60, burst: 1 });
    assert.equal(limiter.take("other", T0 + 60_000).ok, true);
  });

  it("parseToolRateLimit falls back on nonsense and clamps the rest", async () => {
    const { parseToolRateLimit, DEFAULT_TOOL_RATE_LIMIT } = await import("./rate-limit.js");
    assert.deepEqual(parseToolRateLimit("nope"), DEFAULT_TOOL_RATE_LIMIT);
    assert.deepEqual(parseToolRateLimit({ limit: 5, windowSeconds: 30, burst: 2 }), {
      limit: 5,
      windowSeconds: 30,
      burst: 2,
    });
  });
});
