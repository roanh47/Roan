import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createBackoff } from "./backoff.js";

describe("reconnect backoff", () => {
  it("without jitter the delay doubles to the cap and stays there", () => {
    const backoff = createBackoff({ initialDelayMs: 100, maxDelayMs: 450, factor: 2, jitter: 0 });
    assert.equal(backoff.attempt, 0);
    assert.deepEqual(
      [backoff.next(), backoff.next(), backoff.next(), backoff.next(), backoff.next()],
      [100, 200, 400, 450, 450],
    );
    assert.equal(backoff.attempt, 5);
  });

  it("reset forgets the attempt count after a successful handshake", () => {
    const backoff = createBackoff({ initialDelayMs: 100, jitter: 0 });
    backoff.next();
    backoff.next();
    backoff.reset();
    assert.equal(backoff.attempt, 0);
    assert.equal(backoff.next(), 100);
  });

  it("jitter stays within the spread around the base delay", () => {
    const backoff = createBackoff({ initialDelayMs: 1000, maxDelayMs: 1000, jitter: 0.2 });
    for (let i = 0; i < 200; i += 1) {
      const delay = backoff.next();
      assert.ok(delay >= 900 && delay <= 1100, `delay ${String(delay)} outside jitter spread`);
    }
  });

  it("full jitter never returns zero or negative", () => {
    const backoff = createBackoff({ initialDelayMs: 1, maxDelayMs: 1, jitter: 1 });
    for (let i = 0; i < 200; i += 1) {
      assert.ok(backoff.next() >= 1);
    }
  });

  it("invalid options throw instead of producing NaN delays", () => {
    for (const options of [
      { initialDelayMs: 0 },
      { initialDelayMs: -5 },
      { initialDelayMs: 100, maxDelayMs: 50 },
      { factor: 1 },
      { factor: 0.5 },
      { initialDelayMs: Number.NaN },
      { maxDelayMs: Number.NaN },
      { factor: Number.NaN },
      { jitter: Number.NaN },
      { initialDelayMs: Number.POSITIVE_INFINITY },
      { factor: Number.POSITIVE_INFINITY },
    ]) {
      assert.throws(() => createBackoff(options), /invalid backoff options/, JSON.stringify(options));
    }
    assert.throws(() => createBackoff({ jitter: -0.1 }), /jitter must be between 0 and 1/);
    assert.throws(() => createBackoff({ jitter: 1.1 }), /jitter must be between 0 and 1/);
  });
});
