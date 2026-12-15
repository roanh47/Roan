/**
 * Pricing one turn (M31): catalog prices in, USD out, and `null` — never
 * $0 — when the price is unknown.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { catalogCostUsd, turnCostUsd } from "./usage.js";

describe("turnCostUsd", () => {
  it("prices input and output at their per-million rates", () => {
    // 1M in at $1.25 plus 0.5M out at $10.
    assert.equal(
      turnCostUsd({ input: 1_000_000, output: 500_000 }, { inputCost: 1.25, outputCost: 10 }),
      6.25,
    );
    assert.equal(
      turnCostUsd({ input: 1234, output: 567 }, { inputCost: 1.25, outputCost: 10 }),
      0.007213,
    );
  });

  it("a genuinely free model prices at zero", () => {
    assert.equal(turnCostUsd({ input: 100, output: 20 }, { inputCost: 0, outputCost: 0 }), 0);
  });

  it("unknown pricing is null, not free", () => {
    assert.equal(turnCostUsd({ input: 100, output: 20 }, undefined), null);
    assert.equal(turnCostUsd({ input: 100, output: 20 }, { inputCost: 1 }), null);
    assert.equal(turnCostUsd({ input: 100, output: 20 }, { outputCost: 2 }), null);
    assert.equal(
      turnCostUsd({ input: 100, output: 20 }, { inputCost: Number.NaN, outputCost: 2 }),
      null,
    );
  });
});

describe("catalogCostUsd", () => {
  it("prices a catalogued model from its catalog entry", () => {
    // gpt-5 in the snapshot: $1.25 in / $10 out per million.
    assert.equal(catalogCostUsd("openai", "gpt-5", { input: 1_000_000, output: 100_000 }), 2.25);
  });

  it("an uncatalogued provider or model has no price", () => {
    assert.equal(catalogCostUsd(undefined, "gpt-5", { input: 1, output: 1 }), null);
    assert.equal(catalogCostUsd("lmstudio", "local-model", { input: 1, output: 1 }), null);
    assert.equal(catalogCostUsd("openai", "no-such-model", { input: 1, output: 1 }), null);
  });
});
