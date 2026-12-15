import { describe, expect, it } from "vitest";
import { compactNumber, summariseUsage, usageForSession } from "./usage-totals.js";

const HOUR = 3_600_000;
const now = new Date(2026, 10, 28, 12, 0, 0).getTime();

const turn = (ts: number, input: number, output: number) => ({
  type: "turn_end",
  ts,
  data: { usage: { input, output } },
});

describe("usage totals", () => {
  it("adds up today, the last seven days and everything", () => {
    const summary = summariseUsage(
      [
        turn(now - HOUR, 1000, 200),
        turn(now - 2 * HOUR, 500, 100),
        turn(now - 3 * 24 * HOUR, 4000, 400),
        turn(now - 30 * 24 * HOUR, 9000, 900),
        { type: "turn_end", ts: now, data: {} },
        { type: "message", ts: now, data: { usage: { input: 5, output: 5 } } },
      ],
      now,
    );
    expect(summary.today).toEqual({ turns: 2, input: 1500, output: 300, cacheCreation: 0, cacheRead: 0, costUsd: 0 });
    expect(summary.week).toEqual({ turns: 3, input: 5500, output: 700, cacheCreation: 0, cacheRead: 0, costUsd: 0 });
    expect(summary.all).toEqual({ turns: 4, input: 14500, output: 1600, cacheCreation: 0, cacheRead: 0, costUsd: 0 });
  });

  it("lists the days newest first", () => {
    const summary = summariseUsage([turn(now - 3 * 24 * HOUR, 1, 1), turn(now - HOUR, 2, 2)], now);
    expect(summary.days.map((day) => day.day)).toEqual(["2026-11-28", "2026-11-25"]);
    expect(summary.days[0]).toEqual({ day: "2026-11-28", turns: 1, input: 2, output: 2, cacheCreation: 0, cacheRead: 0, costUsd: 0 });
  });

  it("is all zeros with nothing to count", () => {
    const summary = summariseUsage([], now);
    expect(summary.all).toEqual({ turns: 0, input: 0, output: 0, cacheCreation: 0, cacheRead: 0, costUsd: 0 });
    expect(summary.days).toEqual([]);
  });

  it("sums the prices turns recorded, ignoring unpriced turns", () => {
    const summary = summariseUsage(
      [
        { type: "turn_end", ts: now, data: { usage: { input: 10, output: 2 }, costUsd: 0.0015 } },
        turn(now - HOUR, 5, 1),
        { type: "turn_end", ts: now, data: { usage: { input: 1, output: 1 }, costUsd: "free" } },
      ],
      now,
    );
    expect(summary.all.costUsd).toBe(0.0015);
    expect(summary.today.costUsd).toBe(0.0015);
  });

  it("adds up prompt-cache writes and reads beside the plain counts", () => {
    const summary = summariseUsage(
      [
        { type: "turn_end", ts: now, data: { usage: { input: 10, output: 2, cacheCreation: 900, cacheRead: 0 } } },
        { type: "turn_end", ts: now, data: { usage: { input: 5, output: 1, cacheRead: 900 } } },
      ],
      now,
    );
    expect(summary.all.cacheCreation).toBe(900);
    expect(summary.all.cacheRead).toBe(900);
    expect(summary.all.input).toBe(15);
  });

  it("writes large numbers short", () => {
    expect(compactNumber(950)).toBe("950");
    expect(compactNumber(1500)).toBe("1.5k");
    expect(compactNumber(12_345)).toBe("12k");
    expect(compactNumber(1_234_567)).toBe("1.2M");
  });
});

describe("usage for one conversation", () => {
  it("counts only the turns tagged with that session", () => {
    const events = [
      { type: "turn_end", ts: now, data: { session: "a", usage: { input: 10, output: 2 }, costUsd: 0.001 } },
      { type: "turn_end", ts: now, data: { session: "b", usage: { input: 99, output: 9 } } },
      { type: "turn_end", ts: now, data: { session: "a", usage: { input: 5, output: 1 }, costUsd: 0.002 } },
      // A turn from before turn_end carried the session tag is not guessed in.
      { type: "turn_end", ts: now, data: { usage: { input: 500, output: 50 } } },
    ];
    expect(usageForSession(events, "a")).toEqual({ turns: 2, input: 15, output: 3, cacheCreation: 0, cacheRead: 0, costUsd: 0.003 });
    expect(usageForSession(events, "b")).toEqual({ turns: 1, input: 99, output: 9, cacheCreation: 0, cacheRead: 0, costUsd: 0 });
    expect(usageForSession(events, null)).toEqual({ turns: 0, input: 0, output: 0, cacheCreation: 0, cacheRead: 0, costUsd: 0 });
    expect(usageForSession(events, "c")).toEqual({ turns: 0, input: 0, output: 0, cacheCreation: 0, cacheRead: 0, costUsd: 0 });
  });
});
