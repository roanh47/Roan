/**
 * Retry-After and quota handling (M18): the policy in `retry.ts`, the error
 * each adapter throws for a limit answer, and the wait the agent loop
 * actually spends. Waiting is recorded, never real; `fetch` is stubbed.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { Agent } from "../agent.js";
import { createStubProvider } from "../testing/stub-provider.js";
import { ProviderError } from "./adapter.js";
import { createAdapter } from "./factory.js";
import {
  computeDelay,
  isQuotaExhausted,
  parseRetryAfter,
  providerFailure,
  providerUnreachable,
  withRetry,
} from "./retry.js";

const CFG = { baseUrl: "http://127.0.0.1:9/v1", apiKey: "test-key", model: "test-model" };
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("parseRetryAfter and computeDelay", () => {
  it("reads delta-seconds and HTTP-date forms", () => {
    assert.equal(parseRetryAfter("2"), 2000);
    assert.equal(parseRetryAfter("0"), 0);
    const now = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
    assert.equal(parseRetryAfter("Wed, 21 Oct 2015 07:29:30 GMT", now), 90_000);
    assert.equal(parseRetryAfter("Wed, 21 Oct 2015 07:27:00 GMT", now), 0);
    assert.equal(parseRetryAfter(null), undefined);
    assert.equal(parseRetryAfter("soon"), undefined);
    assert.equal(parseRetryAfter("-3"), undefined);
  });

  it("a server-supplied wait wins over backoff, capped", () => {
    assert.equal(computeDelay(1, 2000), 2000);
    assert.equal(computeDelay(3, 2000), 2000);
    assert.equal(computeDelay(1, 3_600_000), 20_000);
    assert.equal(computeDelay(1, 120_000, { maxDelayMs: 300_000 }), 120_000);
  });
});

describe("quota versus rate limit", () => {
  it("names exhausted quota in the shapes providers send", () => {
    assert.equal(isQuotaExhausted(429, '{"error":{"code":"insufficient_quota"}}'), true);
    assert.equal(isQuotaExhausted(429, "You exceeded your current quota"), true);
    assert.equal(isQuotaExhausted(403, "Your credit balance is too low"), true);
    assert.equal(isQuotaExhausted(402, "payment required"), true);
    assert.equal(isQuotaExhausted(429, "rate limit exceeded, slow down"), false);
    assert.equal(isQuotaExhausted(500, "quota"), false);
  });

  it("providerFailure carries the wait and says what kind of limit it is", () => {
    const limited = providerFailure("openai-compat", 429, "slow down", new Headers({ "retry-after": "2" }));
    assert.equal(limited.retryAfterMs, 2000);
    assert.equal(limited.quotaExhausted, false);
    assert.match(limited.message, /rate limit reached \(429\).*retry after 2 seconds/);

    const quota = providerFailure("anthropic", 429, "credit balance is too low", new Headers());
    assert.equal(quota.quotaExhausted, true);
    assert.match(quota.message, /quota\/limit reached \(429\).*retrying will not help/);
  });
});

describe("withRetry", () => {
  it("waits the Retry-After the error carries, then succeeds", async () => {
    const waits: number[] = [];
    let attempts = 0;
    const answer = await withRetry(
      () => {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(
            new ProviderError("stub", "rate limit", 429, { retryAfterMs: 2000 }),
          );
        }
        return Promise.resolve("done");
      },
      { sleep: (ms) => { waits.push(ms); return Promise.resolve(); }, maxDelayMs: 300_000 },
    );
    assert.equal(answer, "done");
    assert.deepEqual(waits, [2000]);
  });

  it("never spends a retry on exhausted quota", async () => {
    let attempts = 0;
    await assert.rejects(
      withRetry(
        () => {
          attempts += 1;
          return Promise.reject(
            new ProviderError("stub", "quota gone", 429, { quotaExhausted: true }),
          );
        },
        { sleep: () => Promise.resolve() },
      ),
      /quota gone/,
    );
    assert.equal(attempts, 1);
  });

  it("shouldRetry can stop a retry that would repeat streamed text", async () => {
    let attempts = 0;
    await assert.rejects(
      withRetry(
        () => {
          attempts += 1;
          return Promise.reject(new ProviderError("stub", "busy", 503));
        },
        { sleep: () => Promise.resolve(), shouldRetry: () => false },
      ),
      /busy/,
    );
    assert.equal(attempts, 1);
  });
});

describe("adapters surface limits", () => {
  it("every adapter throws a ProviderError with retryAfterMs on a 429", async () => {
    for (const provider of ["openai", "anthropic", "google"]) {
      globalThis.fetch = (async () =>
        new Response('{"error":{"message":"slow down"}}', {
          status: 429,
          headers: { "retry-after": "3", "content-type": "application/json" },
        })) as typeof fetch;
      await assert.rejects(
        createAdapter(provider, CFG).send([{ role: "user", content: "hi" }]),
        (error: unknown) => {
          assert.ok(error instanceof ProviderError, `${provider}: not a ProviderError`);
          assert.equal(error.status, 429);
          assert.equal(error.retryAfterMs, 3000, `${provider}: Retry-After dropped`);
          assert.match(error.message, /rate limit reached.*retry after 3 seconds/);
          return true;
        },
      );
    }
  });

  it("a quota answer is marked quotaExhausted, whatever the family", async () => {
    globalThis.fetch = (async () =>
      new Response('{"error":{"code":"insufficient_quota","message":"no credit"}}', {
        status: 429,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    await assert.rejects(
      createAdapter("openai", CFG).send([{ role: "user", content: "hi" }]),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.quotaExhausted, true);
        assert.match(error.message, /quota\/limit reached/);
        return true;
      },
    );
  });
});

describe("the agent loop honours Retry-After", () => {
  it("waits as long as the server asked, then answers", async () => {
    const stub = await createStubProvider([
      { error: { status: 429, body: '{"error":{"message":"slow down"}}', headers: { "retry-after": "2" } } },
      { chunks: [{ content: "Done." }] },
    ]);
    try {
      const waits: number[] = [];
      const agent = new Agent({
        provider: { baseUrl: stub.baseUrl, apiKey: "test-key", model: "stub-model" },
        tools: [],
        systemPrompt: "You are Roan.",
        cwd: process.cwd(),
        retrySleep: (ms) => { waits.push(ms); return Promise.resolve(); },
      });
      assert.equal(await agent.send("Start"), "Done.");
      assert.deepEqual(waits, [2000]);
      assert.equal(stub.requests.length, 2);
    } finally {
      await stub.close();
    }
  });

  it("surfaces exhausted quota at once, in words, without retrying", async () => {
    const stub = await createStubProvider([
      {
        error: {
          status: 429,
          body: '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}',
        },
      },
    ]);
    try {
      const errors: string[] = [];
      const agent = new Agent({
        provider: { baseUrl: stub.baseUrl, apiKey: "test-key", model: "stub-model" },
        tools: [],
        systemPrompt: "You are Roan.",
        cwd: process.cwd(),
        retrySleep: () => Promise.resolve(),
        onEvent: (event) => {
          if (event.type === "error") errors.push(event.message);
        },
      });
      await assert.rejects(agent.send("Start"), /quota\/limit reached/);
      assert.equal(stub.requests.length, 1, "quota must not be retried");
      assert.match(errors.join("\n"), /retrying will not help/);
    } finally {
      await stub.close();
    }
  });
});

describe("first-run error guidance", () => {
  it("a refused key and a missing model name the recovery screen", () => {
    const badKey = providerFailure("openai-compat", 401, "invalid api key", new Headers());
    assert.match(badKey.message, /refused the key/);
    assert.match(badKey.message, /Settings/);
    assert.match(badKey.message, /Models & keys/);
    const missing = providerFailure("google", 404, "model not found", new Headers());
    assert.match(missing.message, /did not find that model/);
    assert.match(missing.message, /Models & keys/);
    // Quota wording still wins over the generic 403 key hint.
    const quota = providerFailure("anthropic", 403, "credit balance is too low", new Headers());
    assert.match(quota.message, /quota\/limit reached/);
  });

  it("an unreachable provider says how to recover and stays retryable", async () => {
    const error = providerUnreachable("lmstudio", "fetch failed");
    assert.match(error.message, /could not reach/);
    assert.match(error.message, /must be running on this device/);
    assert.equal(error.unreachable, true);
    let attempts = 0;
    await assert.rejects(
      withRetry(
        async () => {
          attempts += 1;
          throw error;
        },
        { maxAttempts: 3, sleep: async () => undefined, random: () => 0 },
      ),
      /could not reach/,
    );
    assert.equal(attempts, 3);
  });
});
