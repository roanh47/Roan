/**
 * Reproducible performance bench (not a test, never shipped in the app).
 *
 *   npm run build && npx tsx tests/perf-bench.ts
 *   ROAN_BENCH_EVENTS=50000 npx tsx tests/perf-bench.ts
 *   npm run perf:budget   # same bench, fails if a budget below is blown
 *
 * Budgets (BUDGETS below) are regression tripwires for CI, not targets:
 * each is roughly 6-25x the median measured on the build machine at
 * 20,000 events (round 8: seed 1.1s, readAll 91ms, sync catch-up
 * 1.07s, search 2-31ms, memory search 66-70ms, web search 6-21ms,
 * web index build 179ms / query 9ms, daemon startup 0.48s fresh /
 * 0.87s on the 20,000-event chain; a loaded machine spiked chain
 * startup to 1.9s at 5,000 events, hence the wide startup budget).
 * That headroom absorbs slow shared CI runners while still catching
 * an order-of-magnitude regression — a quadratic fold, a lost index,
 * a full-chain parse at boot. Chain-sized budgets scale with
 * ROAN_BENCH_EVENTS; startup budgets do not (fixed cost dominates).
 * Two medians carry no signal and have no budget: web index query
 * absent and incremental update both median 0.0ms (the incremental
 * update only does work on its first run).
 *
 * Synthesizes one large chain in a temp home and measures, with medians:
 * daemon startup (fresh home and the large chain), a full replication
 * catch-up into an empty store, single appends, whole-chain reads, and
 * search (chain scan, memory ranker, web session search). No network, no
 * model, no API key: the daemon is only started until its ready log line.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { searchStore } from "../src/chain/search.js";
import { EventStore, readAllEvents, type Event } from "../src/chain/store.js";
import { ChainNodeStore } from "../src/daemon/peer-store.js";
import { searchStoreMemories } from "../src/knowledge/search.js";
import { ReplicationSession } from "../src/sync/replicate.js";
import type { Frame, Logger, PeerTransport } from "../src/sync/types.js";
import { searchSessions, SessionSearchIndex } from "../web/src/search.js";

const EVENTS = Number(process.env["ROAN_BENCH_EVENTS"] ?? 20_000);
const CHAIN = "bench-chain";
const WORDS = "chain sync daemon search index session message tool result node peer event store".split(" ");
const quiet: Logger = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

function text(seed: number): string {
  let state = seed * 2654435761 % 4294967296;
  const words: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    state = (state * 1664525 + 1013904223) % 4294967296;
    words.push(WORDS[state % WORDS.length] ?? "chain");
  }
  // One rare needle near the end, one common word everywhere.
  return words.join(" ") + (seed === EVENTS - 5 ? " quixoticneedle" : "");
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Median milliseconds per metric key, filled by report(). */
export const metrics: Record<string, number> = {};

function report(name: string, ms: number, extra = "", key?: string): void {
  if (key !== undefined) metrics[key] = ms;
  console.log(`${name.padEnd(46)} ${ms.toFixed(1).padStart(9)} ms${extra}`);
}

function timed<T>(key: string, name: string, runs: number, run: () => T): T {
  const times: number[] = [];
  let result!: T;
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    result = run();
    times.push(performance.now() - start);
  }
  report(`${name} (median of ${runs})`, median(times), "", key);
  return result;
}

/**
 * Budget per metric at 20,000 events, milliseconds. `scale` budgets
 * grow/shrink with ROAN_BENCH_EVENTS (floored at 5,000 events worth);
 * startup budgets are fixed. See the header for baselines.
 */
export const BUDGETS: Record<string, { ms: number; scale: boolean }> = {
  seedTotal: { ms: 10_000, scale: true },
  readAllEvents: { ms: 1_500, scale: true },
  syncCatchUp: { ms: 8_000, scale: true },
  searchRare: { ms: 500, scale: true },
  searchAbsent: { ms: 500, scale: true },
  searchCommon: { ms: 250, scale: true },
  searchMemories: { ms: 1_000, scale: true },
  searchMemoriesWarm: { ms: 1_000, scale: true },
  webSearchAbsent: { ms: 250, scale: true },
  webSearchCommon: { ms: 500, scale: true },
  webIndexBuild: { ms: 2_000, scale: true },
  webIndexQueryCommon: { ms: 250, scale: true },
  webIndexQueryPhrase: { ms: 250, scale: true },
  startupFresh: { ms: 5_000, scale: false },
  startupChain: { ms: 10_000, scale: false },
};

export interface BudgetResult {
  key: string;
  ms: number | undefined;
  budget: number;
  ok: boolean;
}

/** A missing metric fails: a skipped measurement is not a pass. */
export function evaluateBudgets(
  measured: Record<string, number>,
  events: number,
): BudgetResult[] {
  const factor = Math.max(events, 5_000) / 20_000;
  return Object.entries(BUDGETS).map(([key, budget]) => {
    const limit = budget.scale ? budget.ms * factor : budget.ms;
    const ms = measured[key];
    return { key, ms, budget: limit, ok: ms !== undefined && ms <= limit };
  });
}

/** In-process wire: frames cross as JSON text, exactly like the socket. */
class Loopback implements PeerTransport {
  peer: Loopback | null = null;
  private handler: ((raw: string) => void) | null = null;
  constructor(readonly label: string) {}
  send(frame: Frame): void { this.peer?.handler?.(JSON.stringify(frame)); }
  close(): void { /* bench only */ }
  onMessage(handler: (raw: string) => void): void { this.handler = handler; }
  onClose(): void { /* bench only */ }
}

async function daemonStartup(home: string): Promise<number> {
  const start = performance.now();
  const child = spawn(process.execPath, ["dist/daemon/main.js"], {
    env: { ...process.env, ROAN_HOME: home, ROAN_PORT: "0", ROAN_HOST: "127.0.0.1" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      let seen = "";
      const timer = setTimeout(() => reject(new Error(`daemon did not start: ${seen}`)), 30_000);
      child.stderr.on("data", (chunk: Buffer) => {
        seen += chunk.toString();
        if (seen.includes("roan daemon:")) { clearTimeout(timer); resolve(); }
      });
      child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`daemon exited ${code}: ${seen}`)); });
    });
    return performance.now() - start;
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.on("exit", resolve));
  }
}

async function main(): Promise<void> {
  if (!Number.isSafeInteger(EVENTS) || EVENTS < 100) throw new Error("ROAN_BENCH_EVENTS must be >= 100");
  const root = await mkdtemp(join(tmpdir(), "roan-perf-"));
  try {
    const home = join(root, "home");
    await mkdir(join(home, "state"), { recursive: true });
    await mkdir(join(home, "secrets"), { recursive: true });
    const dbPath = join(home, "state", "chain.db");

    // Seed: this loop is also the single-append measurement.
    const store = EventStore.open(dbPath);
    const seedStart = performance.now();
    store.append(CHAIN, { id: "bench-session", node: "bench-a", type: "session", data: { session: "s1", title: "Bench" } });
    for (let i = 1; i < EVENTS; i += 1) {
      store.append(CHAIN, {
        id: `bench-${i}`, node: "bench-a", ts: 1_700_000_000_000 + i,
        type: i % 2 === 0 ? "assistant" : "message",
        data: { session: "s1", text: text(i) },
      });
    }
    const seedMs = performance.now() - seedStart;
    report(`seed ${EVENTS} appends (per append)`, seedMs / EVENTS, `  total ${seedMs.toFixed(0)} ms`);
    metrics["seedTotal"] = seedMs;

    const events = timed("readAllEvents", "readAllEvents", 5, () => readAllEvents(store, CHAIN));
    console.log(`  events=${events.length} head=${store.head(CHAIN)}`);

    // Full catch-up: empty receiver, hello exchange, JSON frames, real store.
    const syncTimes: number[] = [];
    for (let run = 0; run < 3; run += 1) {
      const receiver = EventStore.open(join(root, `receiver-${run}.db`));
      const wireA = new Loopback("a"); const wireB = new Loopback("b");
      wireA.peer = wireB; wireB.peer = wireA;
      const sender = new ReplicationSession({ store: new ChainNodeStore(store, "bench-a", CHAIN), transport: wireA, logger: quiet });
      const catcher = new ReplicationSession({ store: new ChainNodeStore(receiver, "bench-b", CHAIN), transport: wireB, logger: quiet });
      const start = performance.now();
      sender.start(); catcher.start();
      syncTimes.push(performance.now() - start);
      if (receiver.head(CHAIN) !== EVENTS) throw new Error(`sync incomplete: head ${receiver.head(CHAIN)} != ${EVENTS}`);
      sender.close(); catcher.close(); receiver.close();
    }
    report("large-chain sync catch-up (median of 3)", median(syncTimes),
      `  ${(EVENTS / (median(syncTimes) / 1000)).toFixed(0)} events/s`, "syncCatchUp");

    const rare = timed("searchRare", "searchStore rare needle", 5, () => searchStore(store, CHAIN, "quixoticneedle"));
    const absent = timed("searchAbsent", "searchStore absent", 5, () => searchStore(store, CHAIN, "zzqqabsent"));
    const common = timed("searchCommon", "searchStore common (limit 50)", 5, () => searchStore(store, CHAIN, "chain"));
    console.log(`  hits rare=${rare.hits.length} absent=${absent.hits.length} common=${common.hits.length} truncated=${common.truncated}`);
    const memory = timed("searchMemories", "searchStoreMemories", 5, () => searchStoreMemories(store, CHAIN, "chain sync"));
    console.log(`  memory hits=${memory.length}`);
    const sessions = [{ id: "s1", title: "Bench", messages: EVENTS }];
    const web = timed("webSearchAbsent", "web searchSessions absent", 5, () =>
      searchSessions(events as Event[], sessions, [], "zzqqabsent"));
    const webCommon = timed("webSearchCommon", "web searchSessions common", 5, () =>
      searchSessions(events as Event[], sessions, [], "chain"));
    console.log(`  web hits absent=${web.length} common=${webCommon.length} matches=${webCommon[0]?.matchCount ?? 0}`);
    const index = new SessionSearchIndex();
    timed("webIndexBuild", "web index build", 3, () => {
      const fresh = new SessionSearchIndex();
      fresh.update(events as Event[]);
      return fresh;
    });
    index.update(events as Event[]);
    timed("webIndexQueryAbsent", "web index query absent", 9, () => index.search(sessions, [], "zzqqabsent"));
    timed("webIndexQueryCommon", "web index query common", 9, () => index.search(sessions, [], "chain"));
    timed("webIndexQueryPhrase", "web index query phrase", 9, () => index.search(sessions, [], "chain sync"));
    const appended = [...events, {
      v: 1 as const, chain: CHAIN, seq: EVENTS + 1, id: "bench-new", node: "bench-a",
      ts: 1_700_000_100_000, type: "message" as const,
      data: { session: "s1", text: "incrementalneedle arrives" },
    }];
    timed("webIndexIncremental", "web index incremental update + query", 9, () => {
      index.update(appended as Event[]);
      return index.search(sessions, [], "incrementalneedle");
    });
    const memoryWarm = timed("searchMemoriesWarm", "searchStoreMemories warm index", 9, () =>
      searchStoreMemories(store, CHAIN, "chain sync"));
    console.log(`  memory warm hits=${memoryWarm.length} index segments=${index.size}`);
    store.close();

    if (!existsSync("dist/daemon/main.js")) {
      console.log("daemon startup skipped: run `npm run build` first");
      return;
    }
    const fresh: number[] = [];
    for (let i = 0; i < 3; i += 1) fresh.push(await daemonStartup(join(root, `fresh-${i}`)));
    report("daemon startup, fresh home (median of 3)", median(fresh), "", "startupFresh");
    await writeFile(join(home, "secrets", "identity.json"), JSON.stringify({
      nodeId: "bench-a", chainId: CHAIN, token: "bench-token", createdAt: new Date().toISOString(),
    }));
    const large: number[] = [];
    for (let i = 0; i < 3; i += 1) large.push(await daemonStartup(home));
    report(`daemon startup, ${EVENTS}-event chain (median of 3)`, median(large), "", "startupChain");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith("perf-bench.ts") === true) {
  await main();
  if (process.argv.includes("--check")) {
    const results = evaluateBudgets(metrics, EVENTS);
    for (const result of results) {
      const measured = result.ms === undefined ? "missing" : `${result.ms.toFixed(1)} ms`;
      console.log(
        `budget ${result.key.padEnd(24)} ${measured.padStart(12)} / ${result.budget.toFixed(0)} ms ${result.ok ? "ok" : "OVER"}`,
      );
    }
    const over = results.filter((result) => !result.ok);
    if (over.length > 0) {
      console.error(
        `perf-budget: ${over.length} budget(s) blown: ${over.map((r) => r.key).join(", ")} — ` +
          "a missing metric means the measurement did not run (build first: npm run build)",
      );
      process.exit(1);
    }
    console.log(`perf-budget: all ${results.length} budgets hold at ${EVENTS} events`);
  }
}
