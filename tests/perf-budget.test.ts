import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BUDGETS, evaluateBudgets } from "./perf-bench.js";

// The budget logic only: the bench itself runs in CI as
// `npm run perf:budget` (tests/perf-bench.ts --check), not in this
// suite, so a slow machine cannot flake the unit/source tests.
describe("perf budgets", () => {
  const allFast = Object.fromEntries(Object.keys(BUDGETS).map((key) => [key, 1]));

  it("covers startup, sync and search", () => {
    for (const key of [
      "startupFresh",
      "startupChain",
      "syncCatchUp",
      "searchRare",
      "searchAbsent",
      "webIndexQueryCommon",
    ]) {
      assert.ok(key in BUDGETS, key);
    }
  });

  it("passes when every metric is inside its budget", () => {
    const results = evaluateBudgets(allFast, 20_000);
    assert.ok(results.every((result) => result.ok));
  });

  it("fails a blown budget and names it", () => {
    const results = evaluateBudgets({ ...allFast, syncCatchUp: 60_000 }, 20_000);
    const sync = results.find((result) => result.key === "syncCatchUp");
    assert.equal(sync?.ok, false);
    assert.equal(results.filter((result) => !result.ok).length, 1);
  });

  it("a missing metric fails instead of passing silently", () => {
    const { startupFresh: _dropped, ...rest } = allFast;
    const results = evaluateBudgets(rest, 20_000);
    const startup = results.find((result) => result.key === "startupFresh");
    assert.equal(startup?.ms, undefined);
    assert.equal(startup?.ok, false);
  });

  it("chain budgets scale with event count, startup budgets do not", () => {
    const small = evaluateBudgets(allFast, 5_000);
    const sync = small.find((result) => result.key === "syncCatchUp");
    const startup = small.find((result) => result.key === "startupChain");
    assert.equal(sync?.budget, (BUDGETS["syncCatchUp"]?.ms ?? 0) / 4);
    assert.equal(startup?.budget, BUDGETS["startupChain"]?.ms);
  });
});
