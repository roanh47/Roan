/**
 * Reproducible performance bench (not a test, never shipped in the app).
 *
 *   npm run build && npx tsx tests/perf-bench.ts
 *   ROAN_BENCH_EVENTS=50000 npx tsx tests/perf-bench.ts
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

function report(name: string, ms: number, extra = ""): void {
  console.log(`${name.padEnd(46)} ${ms.toFixed(1).padStart(9)} ms${extra}`);
}

function timed<T>(name: string, runs: number, run: () => T): T {
  const times: number[] = [];
  let result!: T;
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    result = run();
    times.push(performance.now() - start);
  }
  report(`${name} (median of ${runs})`, median(times));
  return result;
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

    const events = timed("readAllEvents", 5, () => readAllEvents(store, CHAIN));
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
      `  ${(EVENTS / (median(syncTimes) / 1000)).toFixed(0)} events/s`);

    const rare = timed("searchStore rare needle", 5, () => searchStore(store, CHAIN, "quixoticneedle"));
    const absent = timed("searchStore absent", 5, () => searchStore(store, CHAIN, "zzqqabsent"));
    const common = timed("searchStore common (limit 50)", 5, () => searchStore(store, CHAIN, "chain"));
    console.log(`  hits rare=${rare.hits.length} absent=${absent.hits.length} common=${common.hits.length} truncated=${common.truncated}`);
    const memory = timed("searchStoreMemories", 5, () => searchStoreMemories(store, CHAIN, "chain sync"));
    console.log(`  memory hits=${memory.length}`);
    const sessions = [{ id: "s1", title: "Bench", messages: EVENTS }];
    const web = timed("web searchSessions absent", 5, () =>
      searchSessions(events as Event[], sessions, [], "zzqqabsent"));
    const webCommon = timed("web searchSessions common", 5, () =>
      searchSessions(events as Event[], sessions, [], "chain"));
    console.log(`  web hits absent=${web.length} common=${webCommon.length} matches=${webCommon[0]?.matchCount ?? 0}`);
    const index = new SessionSearchIndex();
    timed("web index build", 3, () => {
      const fresh = new SessionSearchIndex();
      fresh.update(events as Event[]);
      return fresh;
    });
    index.update(events as Event[]);
    timed("web index query absent", 9, () => index.search(sessions, [], "zzqqabsent"));
    timed("web index query common", 9, () => index.search(sessions, [], "chain"));
    timed("web index query phrase", 9, () => index.search(sessions, [], "chain sync"));
    const appended = [...events, {
      v: 1 as const, chain: CHAIN, seq: EVENTS + 1, id: "bench-new", node: "bench-a",
      ts: 1_700_000_100_000, type: "message" as const,
      data: { session: "s1", text: "incrementalneedle arrives" },
    }];
    timed("web index incremental update + query", 9, () => {
      index.update(appended as Event[]);
      return index.search(sessions, [], "incrementalneedle");
    });
    const memoryWarm = timed("searchStoreMemories warm index", 9, () =>
      searchStoreMemories(store, CHAIN, "chain sync"));
    console.log(`  memory warm hits=${memoryWarm.length} index segments=${index.size}`);
    store.close();

    if (!existsSync("dist/daemon/main.js")) {
      console.log("daemon startup skipped: run `npm run build` first");
      return;
    }
    const fresh: number[] = [];
    for (let i = 0; i < 3; i += 1) fresh.push(await daemonStartup(join(root, `fresh-${i}`)));
    report("daemon startup, fresh home (median of 3)", median(fresh));
    await writeFile(join(home, "secrets", "identity.json"), JSON.stringify({
      nodeId: "bench-a", chainId: CHAIN, token: "bench-token", createdAt: new Date().toISOString(),
    }));
    const large: number[] = [];
    for (let i = 0; i < 3; i += 1) large.push(await daemonStartup(home));
    report(`daemon startup, ${EVENTS}-event chain (median of 3)`, median(large));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await main();
