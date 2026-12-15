/**
 * Round 9 UI fuzz/chaos: seeded random frame sequences fed to the web
 * state store (ChainClient) and the pure folds the screens render from.
 * Deterministic — a failure reproduces from its seed alone, no new
 * dependency (hand-rolled mulberry32). The contract under chaos: never
 * crash, and the snapshot invariants the renderer relies on always
 * hold (typed fields, non-negative counts, unique ids, sorted events,
 * bounded strings, sessions consistent with the chain).
 */

import { describe, expect, test } from "vitest";

import { ChainClient, MAX_STREAM_CHARS, parseFrame } from "./chain.js";
import type { ChainEvent, ChainSnapshot, SessionSummary, SocketLike } from "./chain.js";
import {
  pendingApprovalsBySession,
  planModeFor,
  sentPrompts,
  sessionTree,
  sessionsWithActive,
  sideAnswerFor,
  visibleEvents,
} from "./conversation.js";
import { linkFromLocation, safeHttpUrl } from "./deeplinks.js";
import { doctorChecks, doctorDiagnosticsText } from "./doctor.js";
import { parseBlocks, parseInline } from "./markdown.js";
import { historyStep, HISTORY_IDLE } from "./prompt-history.js";
import { sessionRecap } from "./recap.js";
import { searchSessions } from "./search.js";
import { parseTailnetStatus, tailnetChecklist, tailnetHeadline } from "./tailnet.js";
import { buildRows } from "./components/Transcript.js";
import { compactNumber, summariseUsage, usageForSession } from "./usage-totals.js";
import { parseDaemonUpdateCheck } from "./update.js";

/** mulberry32: tiny seeded PRNG, good enough to shake a reducer. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Rand = () => number;
const pick = <T>(rand: Rand, items: readonly T[]): T =>
  items[Math.floor(rand() * items.length)] as T;
const int = (rand: Rand, max: number): number => Math.floor(rand() * max);

const JUNK_STRINGS = [
  "", " ", "x", "hello world", "<script>alert(1)</script>", "javascript:alert(1)",
  "a".repeat(5_000), "💥".repeat(50), "\u0000\u0001", "s1", "c", "pc", "pending",
  "roan://session/abc", "%E0%A4%A", "'; DROP TABLE--", "line1\nline2",
] as const;

function junk(rand: Rand, depth = 0): unknown {
  const roll = rand();
  if (depth > 3 || roll < 0.35) {
    return pick(rand, [
      null, true, false, 0, -1, 3.5, 1e308, Number.NaN, Number.POSITIVE_INFINITY,
      ...JUNK_STRINGS,
    ]);
  }
  if (roll < 0.6) {
    return Array.from({ length: int(rand, 6) }, () => junk(rand, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (let i = 0; i < int(rand, 6); i++) {
    out[pick(rand, ["id", "title", "status", "name", "seq", "session", "text", "error", "ok", "x"])] =
      junk(rand, depth + 1);
  }
  return out;
}

const EVENT_TYPES = [
  "message", "assistant", "tool_call", "tool_result", "error", "turn_start",
  "turn_end", "approval_request", "tool_approval", "plan_mode", "session",
  "reasoning", "checkpoint", "compaction", "workspace", "unknown_future_type",
] as const;

function randomEvent(rand: Rand, seq: number): Record<string, unknown> {
  return {
    v: pick(rand, [1, 1, 1, 2, "1", null]),
    chain: pick(rand, ["c", "c", "other", "", 42, null]),
    seq: pick(rand, [seq, seq, int(rand, 50), -3, 2.5, "7", null]),
    id: pick(rand, [`e${String(seq)}`, `e${String(int(rand, 20))}`, "", 9, null]),
    node: pick(rand, ["pc", "phone", "", null]),
    ts: pick(rand, [seq * 1_000, 0, -5, "now", null]),
    type: pick(rand, [...EVENT_TYPES, "", 3, null]),
    data: junk(rand),
  };
}

function randomFrame(rand: Rand, seq: number): unknown {
  const kind = pick(rand, [
    "hello", "events", "append", "state", "state", "ask_user", "queue",
    "stream", "notify", "jobs_finished", "control_error", "new_session",
    "chain", "deep_link", "reply", "mystery", "append", "events",
  ] as const);
  switch (kind) {
    case "hello":
      return { t: kind, v: pick(rand, [1, 2]), chain: pick(rand, ["c", "other", "", null]), node: "pc", haveSeq: pick(rand, [0, seq, -1, 1.5, null]) };
    case "events":
      return { t: kind, events: Array.from({ length: int(rand, 8) }, (_, i) => randomEvent(rand, seq + i)) };
    case "append":
      return { t: kind, event: randomEvent(rand, seq) };
    case "state":
      return {
        t: kind,
        data: {
          chain: pick(rand, ["c", null, 5]),
          node: "pc",
          invite: junk(rand),
          inviteExpiresAt: junk(rand),
          invites: junk(rand),
          revokedNodes: junk(rand),
          selfRevoked: junk(rand),
          peers: junk(rand),
          nodes: junk(rand),
          sessions: Array.from({ length: int(rand, 6) }, () => ({
            id: pick(rand, ["s1", "s2", "s1", "", 4, null]),
            title: junk(rand),
            messages: pick(rand, [0, 3, -2, 1.5, "many", null]),
            pinned: junk(rand),
            branchOf: junk(rand),
          })),
          archivedSessions: junk(rand),
          activeSession: pick(rand, ["s1", "s2", null, "", 7]),
          sync: junk(rand),
          model: junk(rand),
          theme: junk(rand),
          permissionMode: junk(rand),
          keybindings: junk(rand),
        },
      };
    case "ask_user":
      return { t: kind, id: pick(rand, ["a1", "", null]), question: pick(rand, ["Which?", "", "x".repeat(9_000), null]), options: junk(rand) };
    case "queue":
      return { t: kind, session: pick(rand, ["s1", "", null]), items: Array.from({ length: int(rand, 5) }, () => pick(rand, ["queued", "y".repeat(9_000), 3, null])) };
    case "stream":
      return { t: kind, session: pick(rand, ["s1", null, 5]), kind: pick(rand, ["assistant", "reasoning", "thought"]), text: pick(rand, ["delta ", "z".repeat(70_000), "", null]) };
    case "notify":
      return { t: kind, kind: pick(rand, ["turn_done", "approval", "nope"]), title: pick(rand, ["Done", "", null]), body: junk(rand), session: junk(rand) };
    case "jobs_finished":
      return { t: kind, jobs: Array.from({ length: int(rand, 4) }, () => ({ id: pick(rand, [1, -1, "2"]), command: junk(rand), status: junk(rand) })) };
    case "control_error":
      return { t: kind, message: pick(rand, ["refused", "e".repeat(9_000), null, 5]) };
    case "new_session":
      return { t: kind, session: pick(rand, ["s9", "", null, 3]) };
    case "chain":
      return { t: kind, chain: pick(rand, ["c2", "", null]), node: "pc", invite: junk(rand), inviteExpiresAt: junk(rand) };
    case "deep_link":
      return { t: kind, link: pick(rand, ["roan://session/s1", null, 42, "x".repeat(9_000)]) };
    case "reply":
      return { t: kind, id: pick(rand, ["req-1", "", null]), data: junk(rand) };
    default:
      return { t: kind, data: junk(rand) };
  }
}

class FakeSocket implements SocketLike {
  readyState = 1;
  sent: string[] = [];
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  onmessage: SocketLike["onmessage"] = null;
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
  deliver(raw: string): void {
    this.onmessage?.({ data: raw });
  }
}

function assertSnapshot(snapshot: ChainSnapshot): void {
  // Plain throws, not expect(): this runs after every fuzzed frame.
  const check = (ok: boolean, what: string): void => {
    if (!ok) throw new Error(`snapshot invariant broken: ${what}`);
  };
  check(Number.isInteger(snapshot.lastSeq) && snapshot.lastSeq >= 0, "lastSeq");
  const ids = new Set<string>();
  let previous: ChainEvent | null = null;
  for (const event of snapshot.events) {
    check(!ids.has(event.id), "duplicate event id");
    ids.add(event.id);
    check(Number.isInteger(event.seq) && event.seq >= 0, "event seq");
    check(Number.isFinite(event.ts) && event.ts >= 0, "event ts");
    if (previous !== null) {
      check(
        previous.seq < event.seq || (previous.seq === event.seq && previous.id < event.id),
        "events sorted",
      );
    }
    previous = event;
  }
  if (previous !== null) check(snapshot.lastSeq >= previous.seq, "lastSeq covers events");
  for (const list of [snapshot.sessions, snapshot.archivedSessions]) {
    const seen = new Set<string>();
    for (const session of list) {
      check(!seen.has(session.id), "duplicate session id");
      seen.add(session.id);
      check(typeof session.title === "string" && session.title.length > 0, "session title");
      check(session.title.length <= 500, "session title bounded");
      check(Number.isInteger(session.messages) && session.messages >= 0, "session messages");
    }
  }
  for (const invite of snapshot.invites) {
    check(["pending", "redeemed", "revoked", "expired"].includes(invite.status), "invite status");
    check(typeof invite.createdBy === "string", "invite createdBy");
    check(invite.redeemedBy === null || typeof invite.redeemedBy === "string", "invite redeemedBy");
    check(Number.isFinite(invite.expiresAt), "invite expiry");
  }
  for (const entry of snapshot.revokedNodes) check(typeof entry.name === "string", "revoked name");
  for (const node of snapshot.nodes) {
    check(typeof node.host === "string", "node host");
    check(Number.isInteger(node.port) && node.port >= 0 && node.port <= 65_535, "node port");
  }
  if (snapshot.sync?.test !== undefined) {
    check(typeof snapshot.sync.test.probe.seq === "number", "sync probe");
    for (const node of snapshot.sync.test.nodes) check(typeof node.node === "string", "sync node");
    for (const pending of snapshot.sync.test.pending) {
      check(typeof pending === "string", "sync pending");
    }
  }
  if (snapshot.ask !== null) {
    check(new Set(snapshot.ask.options).size === snapshot.ask.options.length, "ask options unique");
    check(snapshot.ask.question.length <= 4_000, "ask question bounded");
  }
  if (snapshot.queued !== null) {
    check(snapshot.queued.items.length <= 100, "queue bounded");
    for (const item of snapshot.queued.items) check(item.length <= 2_000, "queue item bounded");
  }
  if (snapshot.stream !== null) {
    check(snapshot.stream.text.length <= MAX_STREAM_CHARS, "stream bounded");
  }
  if (snapshot.error !== null) check(snapshot.error.length <= 2_000, "error bounded");
  const pendingIds = snapshot.pending.map((entry) => entry.id);
  check(new Set(pendingIds).size === pendingIds.length, "pending unique");
}

describe("UI chaos: random frame sequences into the store", () => {
  for (const seed of [1, 7, 42, 1_337, 20_261_215]) {
    test(`seed ${String(seed)}: 400 frames, no crash, invariants hold`, () => {
      const rand = rng(seed);
      const holder: { socket: FakeSocket | null } = { socket: null };
      const client = new ChainClient({
        url: "ws://127.0.0.1/ws",
        node: "pc",
        chain: "c",
        reconnect: false,
        socketFactory: () => {
          holder.socket = new FakeSocket();
          return holder.socket;
        },
      });
      let notifications = 0;
      client.subscribe(() => {
        notifications += 1;
      });
      // A throwing subscriber must not break frame handling.
      client.subscribe(() => {
        throw new Error("broken listener");
      });
      client.connect();
      holder.socket?.onopen?.({});
      for (let step = 0; step < 400; step++) {
        const frame = randomFrame(rand, step);
        const raw = rand() < 0.1 ? pick(rand, ["", "not json", "{", "[]", "null", "42", '"x"']) : JSON.stringify(frame);
        expect(() => holder.socket?.deliver(raw)).not.toThrow();
        assertSnapshot(client.getSnapshot());
      }
      expect(notifications).toBeGreaterThan(0);
      client.disconnect();
    });
  }

  test("parseFrame never throws on mutated JSON and rejects non-strings", () => {
    const rand = rng(99);
    const alphabet = '{}[]",:0123456789truefalsn.eE+-\\ abcdef';
    for (let i = 0; i < 1_000; i++) {
      const length = int(rand, 120);
      let raw = "";
      for (let j = 0; j < length; j++) raw += alphabet[int(rand, alphabet.length)];
      expect(() => parseFrame(raw)).not.toThrow();
    }
    for (const raw of [null, undefined, 42, {}, [], true]) {
      expect(parseFrame(raw)).toBeNull();
    }
  });

  test("the malformed state fields that used to crash React are normalised", () => {
    const frame = parseFrame(
      JSON.stringify({
        t: "state",
        data: {
          chain: "c",
          node: "pc",
          invites: [{ id: "i1", expiresAt: 1, status: { x: 1 }, createdBy: { y: 2 }, redeemedBy: { z: 3 } }],
          revokedNodes: [{ node: "a", name: { x: 1 } }],
          nodes: [{ node: "a", name: "A", host: { x: 1 }, port: "evil" }],
          sessions: [
            { id: "s", title: { x: 1 }, messages: -5 },
            { id: "s", title: "duplicate", messages: "many" },
          ],
          sync: { targetHead: "soon", upToDate: true, test: { probe: null, nodes: [null], pending: [7], ok: true } },
        },
      }),
    );
    expect(frame?.t).toBe("state");
    if (frame?.t !== "state") return;
    expect(frame.data.invites?.[0]).toEqual({
      id: "i1", expiresAt: 1, status: "expired", createdBy: "", redeemedBy: null,
    });
    expect(frame.data.revokedNodes).toEqual([{ node: "a", name: "a" }]);
    expect(frame.data.nodes?.[0]).toMatchObject({ host: "", port: 0 });
    expect(frame.data.sessions).toEqual([{ id: "s", title: "Untitled chat", messages: 0 }]);
    expect(frame.data.sync?.test).toBeUndefined();
    expect(frame.data.sync?.targetHead).toBeNull();
  });

  test("negative/fractional seq and infinite stamps are refused", () => {
    const raw =
      '{"t":"append","event":{"v":1,"chain":"c","seq":-3.5,"id":"e","node":"pc","ts":1e999,"type":"message","data":{}}}';
    expect(parseFrame(raw)).toBeNull();
    expect(parseFrame('{"t":"hello","v":1,"chain":"","node":"pc","haveSeq":1e999}')).toBeNull();
  });

  test("a reply error object is normalised before any panel renders it", async () => {
    const holder: { socket: FakeSocket | null } = { socket: null };
    const client = new ChainClient({
      url: "ws://127.0.0.1/ws",
      node: "pc",
      chain: "c",
      reconnect: false,
      socketFactory: () => {
        holder.socket = new FakeSocket();
        return holder.socket;
      },
    });
    client.connect();
    holder.socket?.onopen?.({});
    const answer = client.request<{ error?: unknown }>("whatever");
    const sent = JSON.parse(holder.socket?.sent.at(-1) ?? "{}") as { req?: string };
    holder.socket?.deliver(
      JSON.stringify({ t: "reply", id: sent.req, data: { ok: false, error: { boom: true } } }),
    );
    await expect(answer).resolves.toEqual({ ok: false, error: "the daemon refused" });
    client.disconnect();
  });

  test("switching chains clears the old chain's sessions and strips", () => {
    const holder: { socket: FakeSocket | null } = { socket: null };
    const client = new ChainClient({
      url: "ws://127.0.0.1/ws",
      node: "pc",
      chain: "c",
      reconnect: false,
      socketFactory: () => {
        holder.socket = new FakeSocket();
        return holder.socket;
      },
    });
    client.connect();
    holder.socket?.onopen?.({});
    holder.socket?.deliver(
      JSON.stringify({
        t: "state",
        data: {
          chain: "c", node: "pc",
          sessions: [{ id: "s1", title: "Old", messages: 2 }],
          activeSession: "s1",
        },
      }),
    );
    holder.socket?.deliver(JSON.stringify({ t: "queue", session: "s1", items: ["waiting"] }));
    expect(client.getSnapshot().sessions).toHaveLength(1);
    holder.socket?.deliver(JSON.stringify({ t: "hello", v: 1, chain: "other", node: "pc", haveSeq: 0 }));
    const snapshot = client.getSnapshot();
    expect(snapshot.chain).toBe("other");
    expect(snapshot.sessions).toEqual([]);
    expect(snapshot.activeSession).toBeNull();
    expect(snapshot.queued).toBeNull();
    client.disconnect();
  });
});

describe("UI chaos: pure folds over malformed events", () => {
  test("conversation folds, search, recap, usage and rows never crash", () => {
    const rand = rng(2_026);
    for (let round = 0; round < 60; round++) {
      const events: ChainEvent[] = Array.from({ length: int(rand, 40) }, (_, i) => ({
        v: 1,
        chain: "c",
        seq: i + 1,
        id: `e${String(i)}`,
        node: "pc",
        ts: pick(rand, [i * 1_000, -1, Number.POSITIVE_INFINITY, Number.NaN]),
        type: pick(rand, EVENT_TYPES),
        data: junk(rand),
      }));
      const sessions: SessionSummary[] = Array.from({ length: int(rand, 8) }, (_, i) => ({
        id: `s${String(i % 3)}`,
        title: `Chat ${String(i)}`,
        messages: int(rand, 10),
        ...(rand() < 0.5 ? { branchOf: { session: `s${String(int(rand, 3))}`, seq: int(rand, 10) } } : {}),
      }));
      expect(() => {
        planModeFor(events, "s1");
        visibleEvents(events, "s1", sessions);
        sideAnswerFor(events, { session: "s1", question: "q" });
        sentPrompts(events);
        sessionsWithActive(sessions, "missing");
        searchSessions(events, sessions, [], pick(rand, ["hello", "x", "💥", "a".repeat(500)]));
        buildRows(events, "pc");
      }).not.toThrow();
      const tree = sessionTree(sessions);
      expect(new Set(tree.map((row) => row.session.id)).size).toBe(tree.length);
      for (const row of tree) expect(row.depth).toBeLessThanOrEqual(20);
      for (const count of pendingApprovalsBySession(events, sessions).values()) {
        expect(count).toBeGreaterThan(0);
      }
      const recap = sessionRecap(events, "s1");
      if (recap !== null) {
        expect(recap.userMessages).toBeGreaterThanOrEqual(0);
        expect(recap.failures).toBeGreaterThanOrEqual(0);
        expect(recap.summary === null || recap.summary.length <= 4_000).toBe(true);
        for (const tool of recap.tools) expect(tool.count).toBeGreaterThan(0);
      }
      const usage = summariseUsage(events, 1_700_000_000_000);
      for (const totals of [usage.today, usage.week, usage.all]) {
        expect(Number.isFinite(totals.input) && totals.input >= 0).toBe(true);
        expect(Number.isFinite(totals.costUsd) && totals.costUsd >= 0).toBe(true);
      }
      expect(usageForSession(events, "s1").turns).toBeGreaterThanOrEqual(0);
    }
  });

  test("a 20k-deep branch chain does not overflow the drawer fold", () => {
    const sessions: SessionSummary[] = Array.from({ length: 20_000 }, (_, i) => ({
      id: `s${String(i)}`,
      title: `Chat ${String(i)}`,
      messages: 0,
      ...(i > 0 ? { branchOf: { session: `s${String(i - 1)}`, seq: i } } : {}),
    }));
    const rows = sessionTree(sessions);
    expect(rows).toHaveLength(20_000);
    expect(rows.at(-1)?.depth).toBe(20);
  });

  test("markdown, history, numbers and links survive junk", () => {
    const rand = rng(7);
    for (let i = 0; i < 500; i++) {
      const text = Array.from({ length: int(rand, 30) }, () => pick(rand, JUNK_STRINGS)).join(
        pick(rand, ["\n", " ", "|", "`", "**", "[", "](", "$$", "# "]),
      );
      expect(() => {
        parseBlocks(text);
        for (const token of parseInline(text)) {
          if (token.kind === "link") expect(token.href).toMatch(/^https?:\/\//);
        }
      }).not.toThrow();
    }
    expect(compactNumber(Number.NaN)).toBe("0");
    expect(compactNumber(Number.POSITIVE_INFINITY)).toBe("0");
    expect(compactNumber(-5)).toBe("0");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,x")).toBeNull();
    expect(safeHttpUrl("https://example.com/sign-in")).toBe("https://example.com/sign-in");
    expect(linkFromLocation("", "#roan://%E0%A4%A")?.kind).toBe("invalid");
    let nav = HISTORY_IDLE;
    for (let i = 0; i < 200; i++) {
      const step = historyStep(["a", "b"], nav, "draft", rand() < 0.5 ? -1 : 1);
      if (step !== null) nav = step.nav;
      if (nav.index !== null) expect(nav.index).toBeGreaterThanOrEqual(0);
    }
    expect(historyStep(["a"], { index: Number.NaN, saved: "d" }, "x", -1)?.value).toBe("a");
  });

  test("doctor, update and tailnet replies are validated, not trusted", () => {
    const rand = rng(13);
    for (let i = 0; i < 300; i++) {
      const reply = junk(rand) as Parameters<typeof doctorChecks>[0];
      expect(() => {
        for (const check of doctorChecks(reply)) expect(typeof check.detail).toBe("string");
        doctorDiagnosticsText(reply);
        parseDaemonUpdateCheck(reply as Parameters<typeof parseDaemonUpdateCheck>[0]);
        const report = parseTailnetStatus(junk(rand));
        if (report !== null) {
          tailnetHeadline(report);
          tailnetChecklist(report);
          expect(report.authUrl === null || /^https?:\/\//.test(report.authUrl)).toBe(true);
          expect(report.peersOnline).toBeGreaterThanOrEqual(0);
        }
      }).not.toThrow();
    }
    expect(
      parseTailnetStatus({ state: "needs-login", authUrl: "javascript:alert(1)", peers: "no", magicDns: null })
        ?.authUrl,
    ).toBeNull();
    expect(doctorChecks({ ok: true, chainCheck: { ok: false, count: 1, head: 1, problems: "no" as unknown as string[] } })[2]?.detail)
      .toBe("problems found, none named");
  });
});
