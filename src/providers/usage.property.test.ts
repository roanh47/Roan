/**
 * Property suite: cost pricing and usage normalisation.
 *
 * Invariants: an unknown price is `null`, never $0; a known price gives a
 * non-negative cost that is monotone in every token count and price,
 * linear under scaling and splitting (up to the documented 6-decimal
 * rounding), and orders cache reads under plain input under cache writes.
 * Normalising any provider's shape gives the same counts and is
 * idempotent; session totals commute and split; the status line parses
 * back to the counts it claims. Token domain is the realistic one
 * (counts to 10^9, prices to $10^3 per million): beyond it a double
 * cannot represent the cents anyway.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkProperty, type Rng } from "../testing/property.js";
import { normalizeUsage, sessionTotal, usageLine, type TokenUsage } from "../usage.js";
import {
  CACHE_READ_MULTIPLIER,
  CACHE_WRITE_MULTIPLIER,
  turnCostUsd,
  type TurnTokens,
} from "./usage.js";

function genTokens(rng: Rng): Required<TurnTokens> {
  return {
    input: rng.int(0, 2_000_000),
    output: rng.int(0, 2_000_000),
    cacheCreation: rng.int(0, 1_000_000),
    cacheRead: rng.int(0, 1_000_000),
  };
}

function genPrice(rng: Rng): { inputCost: number; outputCost: number } {
  return { inputCost: rng.int(0, 100_000) / 100, outputCost: rng.int(0, 100_000) / 100 };
}

/** The unrounded price, from the documented rates and multipliers. */
function exactCost(tokens: TurnTokens, price: { inputCost: number; outputCost: number }): number {
  return (
    (tokens.input + (tokens.cacheCreation ?? 0) * CACHE_WRITE_MULTIPLIER +
      (tokens.cacheRead ?? 0) * CACHE_READ_MULTIPLIER) / 1_000_000 * price.inputCost +
    tokens.output / 1_000_000 * price.outputCost
  );
}

describe("property: turnCostUsd", () => {
  it("is null exactly when a price is unknown, and the exact price rounded to 6 decimals otherwise", () => {
    checkProperty({ seed: 0x9d01, runs: 600 }, (rng) => ({
      tokens: genTokens(rng),
      price: genPrice(rng),
      broken: rng.pick([
        undefined, {}, { inputCost: 1 }, { outputCost: 1 },
        { inputCost: -1, outputCost: 1 }, { inputCost: 1, outputCost: Number.NaN },
        { inputCost: Number.POSITIVE_INFINITY, outputCost: 1 },
      ] as const),
    }), ({ tokens, price, broken }) => {
      assert.equal(turnCostUsd(tokens, broken), null, "unknown price is not a free turn");
      const cost = turnCostUsd(tokens, price);
      assert.ok(cost !== null && cost >= 0 && Number.isFinite(cost));
      assert.ok(Math.abs(cost - exactCost(tokens, price)) <= 0.5e-6 + 1e-12,
        "within half a rounding unit of exact");
      assert.ok(Math.abs(cost * 1e6 - Math.round(cost * 1e6)) < 1e-6, "6-decimal grid");
    });
  });

  it("zero tokens and free models cost zero; bad counts count as zero, never negative", () => {
    checkProperty({ seed: 0x9d02, runs: 400 }, (rng) => ({
      tokens: genTokens(rng),
      price: genPrice(rng),
      bad: rng.pick([-1, -1_000_000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]),
    }), ({ tokens, price, bad }) => {
      assert.equal(turnCostUsd({ input: 0, output: 0 }, price), 0);
      assert.equal(turnCostUsd(tokens, { inputCost: 0, outputCost: 0 }), 0);
      // Regression: a negative count used to price as negative USD.
      for (const field of ["input", "output", "cacheCreation", "cacheRead"] as const) {
        assert.equal(
          turnCostUsd({ ...tokens, [field]: bad }, price),
          turnCostUsd({ ...tokens, [field]: 0 }, price),
          `${field}=${String(bad)} counts as zero`,
        );
      }
    });
  });

  it("is monotone in every token count and every price", () => {
    checkProperty({ seed: 0x9d03, runs: 500 }, (rng) => ({
      tokens: genTokens(rng),
      price: genPrice(rng),
      bump: rng.int(1, 1_000_000),
    }), ({ tokens, price, bump }) => {
      const base = turnCostUsd(tokens, price) as number;
      for (const field of ["input", "output", "cacheCreation", "cacheRead"] as const) {
        assert.ok((turnCostUsd({ ...tokens, [field]: tokens[field] + bump }, price) as number) >= base,
          `more ${field} never costs less`);
      }
      assert.ok((turnCostUsd(tokens, { ...price, inputCost: price.inputCost + 1 }) as number) >= base);
      assert.ok((turnCostUsd(tokens, { ...price, outputCost: price.outputCost + 1 }) as number) >= base);
    });
  });

  it("scales and splits linearly, up to rounding", () => {
    checkProperty({ seed: 0x9d04, runs: 500 }, (rng) => ({
      a: genTokens(rng),
      b: genTokens(rng),
      price: genPrice(rng),
      factor: rng.int(2, 9),
    }), ({ a, b, price, factor }) => {
      const scaled = {
        input: a.input * factor, output: a.output * factor,
        cacheCreation: a.cacheCreation * factor, cacheRead: a.cacheRead * factor,
      };
      const base = turnCostUsd(a, price) as number;
      assert.ok(Math.abs((turnCostUsd(scaled, price) as number) - factor * base) <= (factor + 1) * 0.5e-6,
        "scaling tokens scales cost");
      const joined = {
        input: a.input + b.input, output: a.output + b.output,
        cacheCreation: a.cacheCreation + b.cacheCreation, cacheRead: a.cacheRead + b.cacheRead,
      };
      const split = base + (turnCostUsd(b, price) as number);
      assert.ok(Math.abs((turnCostUsd(joined, price) as number) - split) <= 1.5e-6,
        "pricing a session in pieces prices the whole");
    });
  });

  it("orders cache read under plain input under cache write, per million tokens", () => {
    checkProperty({ seed: 0x9d05, runs: 300 }, (rng) => genPrice(rng), (price) => {
      const read = turnCostUsd({ input: 0, output: 0, cacheRead: 1_000_000 }, price) as number;
      const plain = turnCostUsd({ input: 1_000_000, output: 0 }, price) as number;
      const write = turnCostUsd({ input: 0, output: 0, cacheCreation: 1_000_000 }, price) as number;
      assert.ok(read <= plain && plain <= write, "0.1x <= 1x <= 1.25x");
      assert.ok(Math.abs(read - price.inputCost * CACHE_READ_MULTIPLIER) <= 0.5e-6);
      assert.ok(Math.abs(write - price.inputCost * CACHE_WRITE_MULTIPLIER) <= 0.5e-6);
    });
  });
});

describe("property: usage normalisation and totals", () => {
  it("every provider shape for the same counts normalises identically, and idempotently", () => {
    checkProperty({ seed: 0x9d06, runs: 500 }, (rng) => genTokens(rng), (tokens) => {
      const expected: TokenUsage = {
        input: tokens.input, output: tokens.output,
        ...(tokens.cacheCreation > 0 ? { cacheCreation: tokens.cacheCreation } : {}),
        ...(tokens.cacheRead > 0 ? { cacheRead: tokens.cacheRead } : {}),
      };
      const shapes: unknown[] = [
        { prompt_tokens: tokens.input, completion_tokens: tokens.output },
        { input_tokens: tokens.input, output_tokens: tokens.output,
          cache_creation_input_tokens: tokens.cacheCreation, cache_read_input_tokens: tokens.cacheRead },
        { promptTokenCount: tokens.input, candidatesTokenCount: tokens.output },
        { input: tokens.input, output: tokens.output,
          cacheCreation: tokens.cacheCreation, cacheRead: tokens.cacheRead },
        { usage: { prompt_tokens: tokens.input, completion_tokens: tokens.output } },
        { usageMetadata: { promptTokenCount: tokens.input, candidatesTokenCount: tokens.output } },
      ];
      for (const [index, shape] of shapes.entries()) {
        const normalised = normalizeUsage(shape);
        assert.ok(normalised !== null, `shape ${String(index)} recognised`);
        assert.equal(normalised.input, expected.input);
        assert.equal(normalised.output, expected.output);
        if (index === 1 || index === 3) assert.deepEqual(normalised, expected, "cache counts preserved");
        assert.deepEqual(normalizeUsage(normalised), normalised, "normalising twice is a no-op");
      }
    });
  });

  it("junk normalises to null or to sane counts, never throws", () => {
    checkProperty({ seed: 0x9d07, runs: 600 }, (rng) => {
      const junk: unknown[] = [null, undefined, 42, "usage", [], {}, { usage: null },
        { prompt_tokens: -5 }, { input_tokens: "many" }, { input: Number.NaN, output: -1 },
        { usage: { prompt_tokens: rng.int(0, 1000) } }];
      return rng.pick(junk);
    }, (raw) => {
      const normalised = normalizeUsage(raw);
      if (normalised !== null) {
        assert.ok(Number.isFinite(normalised.input) && normalised.input >= 0);
        assert.ok(Number.isFinite(normalised.output) && normalised.output >= 0);
      }
    });
  });

  it("sessionTotal commutes, splits and ignores empty entries", () => {
    checkProperty({ seed: 0x9d08, runs: 400 }, (rng) => {
      const usages = rng.array(rng.int(0, 12), (r) => genTokens(r));
      return { usages, shuffled: rng.shuffle(usages), cut: rng.int(0, usages.length) };
    }, ({ usages, shuffled, cut }) => {
      const total = sessionTotal(usages);
      assert.deepEqual(sessionTotal(shuffled), total, "order does not matter");
      assert.deepEqual(sessionTotal([...usages, null, undefined]), total, "empty entries ignored");
      const left = sessionTotal(usages.slice(0, cut));
      const right = sessionTotal(usages.slice(cut));
      assert.equal(left.input + right.input, total.input, "split sums to whole");
      assert.equal(left.output + right.output, total.output);
      assert.equal((left.cacheRead ?? 0) + (right.cacheRead ?? 0), total.cacheRead ?? 0);
      assert.deepEqual(sessionTotal([]), { input: 0, output: 0 });
    });
  });

  it("usageLine parses back to its counts and prices monotonically", () => {
    checkProperty({ seed: 0x9d09, runs: 400 }, (rng) => ({
      tokens: genTokens(rng),
      price: { input: rng.int(0, 10_000) / 100, output: rng.int(0, 10_000) / 100 },
      bump: rng.int(1, 100_000),
    }), ({ tokens, price, bump }) => {
      assert.equal(usageLine(null), "no usage");
      const line = usageLine(tokens, price);
      const match = /^([\d,]+) in · ([\d,]+) out(?: · [\d,]+ cached)?(?: · [\d,]+ cache write)? · \$(\d+\.\d{4})$/.exec(line);
      assert.ok(match !== null, line);
      assert.equal(Number((match[1] as string).replaceAll(",", "")), tokens.input);
      assert.equal(Number((match[2] as string).replaceAll(",", "")), tokens.output);
      assert.ok(!usageLine(tokens).includes("$"), "no price, no cost suffix");
      const dearer = usageLine({ ...tokens, input: tokens.input + bump }, price);
      const costOf = (text: string): number => Number(/\$(\d+\.\d{4})$/.exec(text)?.[1]);
      assert.ok(costOf(dearer) >= costOf(line), "more input never shows a cheaper line");
    });
  });
});
