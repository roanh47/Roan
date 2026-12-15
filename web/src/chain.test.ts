import { describe, expect, test } from "vitest";
import { ChainClient, openTurn, parseFrame, turnPhase, turnQuietMs } from "./chain.js";
import type { SocketLike } from "./chain.js";
import type { ChainEvent, OpenTurn } from "./chain.js";

let seq = 0;
function event(type: ChainEvent["type"], data: Record<string, unknown> = {}, node = "this"): ChainEvent {
  seq += 1;
  return { id: `e${String(seq)}`, seq, ts: seq, node, type, data, v: 1, chain: "c" };
}

function run(events: readonly ChainEvent[]): string {
  const turn: OpenTurn | null = openTurn(events);
  return turnPhase(events, turn);
}

describe("turnPhase", () => {
  test("no turn is no phase", () => {
    expect(turnPhase([], null)).toBe("");
  });

  test("a turn with nothing after its start is thinking", () => {
    expect(run([event("turn_start", {})])).toBe("thinking");
  });

  test("assistant output means writing", () => {
    expect(
      run([event("turn_start", {}), event("assistant", { text: "par" })]),
    ).toBe("writing");
  });

  test("a tool call means running that tool, by name", () => {
    expect(
      run([event("turn_start", {}), event("assistant", { text: "hm" }), event("tool_call", { name: "read_dir" })]),
    ).toBe("running read_dir");
  });

  test("a tool call without a name still says something honest", () => {
    expect(run([event("turn_start", {}), event("tool_call", {})])).toBe("running a tool");
  });

  test("events from an earlier turn do not count", () => {
    const stale = event("tool_call", { name: "old_tool" });
    expect(
      run([
        stale,
        event("turn_end", {}),
        event("turn_start", {}),
        event("assistant", { text: "x" }),
      ]),
    ).toBe("writing");
  });

  test("a closed turn is no phase", () => {
    expect(run([event("turn_start", {}), event("assistant", { text: "x" }), event("turn_end", {})])).toBe("");
  });
});

describe("turnQuietMs", () => {
  test("no open turn is never quiet", () => {
    expect(turnQuietMs([], null, 5_000)).toBe(0);
  });

  test("a turn with only its start has been quiet since the start", () => {
    const start = { ...event("turn_start", {}), ts: 1_000 };
    const turn = openTurn([start]);
    expect(turnQuietMs([start], turn, 61_000)).toBe(60_000);
  });

  test("events inside the turn reset the clock", () => {
    const events = [
      { ...event("turn_start", {}), ts: 1_000 },
      { ...event("tool_call", { name: "read" }), ts: 70_000 },
    ];
    const turn = openTurn(events);
    expect(turnQuietMs(events, turn, 80_000)).toBe(10_000);
  });

  test("events from before the turn do not count", () => {
    const events = [
      { ...event("assistant", { text: "past" }), ts: 900_000 },
      { ...event("turn_start", {}), ts: 1_000 },
    ];
    const turn = openTurn(events);
    expect(turnQuietMs(events, turn, 2_000)).toBe(1_000);
  });
});

describe("stream frames", () => {
  test("a fragment of the answer parses with its session and kind", () => {
    expect(
      parseFrame(JSON.stringify({ t: "stream", session: "s1", kind: "assistant", text: "Hello" })),
    ).toEqual({ t: "stream", session: "s1", kind: "assistant", text: "Hello" });
  });

  test("a global fragment (no session) is allowed", () => {
    expect(parseFrame(JSON.stringify({ t: "stream", kind: "reasoning", text: "hmm" }))).toEqual({
      t: "stream",
      session: null,
      kind: "reasoning",
      text: "hmm",
    });
  });

  test("an unknown kind or empty text is refused rather than drawn", () => {
    expect(parseFrame(JSON.stringify({ t: "stream", kind: "thought", text: "x" }))).toBeNull();
    expect(parseFrame(JSON.stringify({ t: "stream", kind: "assistant", text: "" }))).toBeNull();
  });
});

describe("queue frames", () => {
  test("a queue update parses with its session and items", () => {
    expect(parseFrame(JSON.stringify({ t: "queue", session: "s1", items: ["one", "two"] }))).toEqual({
      t: "queue",
      session: "s1",
      items: ["one", "two"],
    });
  });

  test("a non-string item is refused rather than shown", () => {
    expect(parseFrame(JSON.stringify({ t: "queue", session: "s1", items: ["ok", 3] }))).toBeNull();
  });
});

describe("ask_user frames", () => {
  test("a question parses with its id and options", () => {
    expect(
      parseFrame(JSON.stringify({ t: "ask_user", id: "a1", question: "Which one?", options: ["x", "y"] })),
    ).toEqual({ t: "ask_user", id: "a1", question: "Which one?", options: ["x", "y"] });
  });

  test("a question without text is refused", () => {
    expect(parseFrame(JSON.stringify({ t: "ask_user", id: "a1", question: " " }))).toBeNull();
  });
});

describe("jobs_finished frames", () => {
  test("a job that ended parses with its command and status", () => {
    expect(
      parseFrame(JSON.stringify({ t: "jobs_finished", jobs: [{ id: 3, command: "npm run dev", status: "exited" }] })),
    ).toEqual({ t: "jobs_finished", jobs: [{ id: 3, command: "npm run dev", status: "exited" }] });
  });

  test("a frame with a broken job row is refused", () => {
    expect(parseFrame(JSON.stringify({ t: "jobs_finished", jobs: [{ id: "3" }] }))).toBeNull();
  });
});

describe("absorbing a greeting batch", () => {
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
    deliver(frame: unknown): void {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
  }

  function batchEvent(seq: number): ChainEvent {
    return { id: `b-${seq}`, seq, ts: seq, node: "pc", type: "message", data: { text: `m${seq}` }, v: 1, chain: "c" };
  }

  test("shuffled, duplicated and overlapping batches land once, in seq order", () => {
    let socket: FakeSocket | null = null;
    const client = new ChainClient({
      url: "ws://127.0.0.1/ws",
      node: "pc",
      chain: "c",
      reconnect: false,
      socketFactory: () => {
        socket = new FakeSocket();
        return socket;
      },
    });
    client.connect();
    socket?.onopen?.({});
    // Out of order inside the batch, with a duplicate.
    socket?.deliver({ t: "events", events: [batchEvent(3), batchEvent(1), batchEvent(2), batchEvent(2)] });
    expect(client.getSnapshot().events.map((e) => e.seq)).toEqual([1, 2, 3]);
    // A reconnect greeting overlaps what is already held and extends it.
    socket?.deliver({ t: "events", events: [batchEvent(2), batchEvent(3), batchEvent(5), batchEvent(4)] });
    expect(client.getSnapshot().events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(client.getSnapshot().lastSeq).toBe(5);
    // A single out-of-order append inserts; a duplicate is ignored.
    socket?.deliver({ t: "append", event: batchEvent(7) });
    socket?.deliver({ t: "append", event: batchEvent(6) });
    socket?.deliver({ t: "append", event: batchEvent(6) });
    expect(client.getSnapshot().events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    client.disconnect();
  });
});
