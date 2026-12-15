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
    // Out of order inside the batch, with a duplicate.
    holder.socket?.deliver({ t: "events", events: [batchEvent(3), batchEvent(1), batchEvent(2), batchEvent(2)] });
    expect(client.getSnapshot().events.map((e) => e.seq)).toEqual([1, 2, 3]);
    // A reconnect greeting overlaps what is already held and extends it.
    holder.socket?.deliver({ t: "events", events: [batchEvent(2), batchEvent(3), batchEvent(5), batchEvent(4)] });
    expect(client.getSnapshot().events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(client.getSnapshot().lastSeq).toBe(5);
    // A single out-of-order append inserts; a duplicate is ignored.
    holder.socket?.deliver({ t: "append", event: batchEvent(7) });
    holder.socket?.deliver({ t: "append", event: batchEvent(6) });
    holder.socket?.deliver({ t: "append", event: batchEvent(6) });
    expect(client.getSnapshot().events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    client.disconnect();
  });
});

describe("offline queueing and auth refusal", () => {
  class FakeSocket implements SocketLike {
    readyState = 0;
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
      this.onclose?.({});
    }
    open(): void {
      this.readyState = 1;
      this.onopen?.({});
    }
    frames(): { t: string; event?: { id: string } }[] {
      return this.sent.map((raw) => JSON.parse(raw) as { t: string; event?: { id: string } });
    }
  }

  function harness(options: { controlToken?: string | null } = {}) {
    const sockets: FakeSocket[] = [];
    let ids = 0;
    const client = new ChainClient({
      url: "ws://127.0.0.1/ws",
      node: "pc",
      chain: "c",
      controlToken: "controlToken" in options ? options.controlToken : "token",
      reconnect: { minMs: 1, maxMs: 2 },
      newId: () => `msg-${++ids}`,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    return { client, sockets };
  }

  test("a message typed while down queues and flushes in order on reconnect", async () => {
    const { client, sockets } = harness();
    client.connect();
    sockets[0]?.open();
    sockets[0]?.close();
    const first = client.sendMessage("first while down", "s1");
    const second = client.sendMessage("second while down", "s1");
    expect(first.queued).toBe(true);
    expect(client.getSnapshot().pending.map((p) => p.text)).toEqual([
      "first while down",
      "second while down",
    ]);
    // The reconnect timer opens a fresh socket; opening it flushes.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const next = sockets[sockets.length - 1];
    next?.open();
    const appends = next?.frames().filter((f) => f.t === "append") ?? [];
    expect(appends.map((f) => f.event?.id)).toEqual([first.id, second.id]);
    expect(client.getSnapshot().pending.every((p) => !p.queued)).toBe(true);
    client.disconnect();
  });

  test("a message sent just before a drop is resent with the same id", async () => {
    const { client, sockets } = harness();
    client.connect();
    sockets[0]?.open();
    const sent = client.sendMessage("did that land", "s1");
    expect(sent.queued).toBe(false);
    sockets[0]?.close();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const next = sockets[sockets.length - 1];
    next?.open();
    const appends = next?.frames().filter((f) => f.t === "append") ?? [];
    expect(appends.map((f) => f.event?.id)).toEqual([sent.id]);
    // The echo clears the outbox: no third send on the next reconnect.
    next?.onmessage?.({
      data: JSON.stringify({
        t: "append",
        event: { v: 1, chain: "c", seq: 1, id: sent.id, node: "pc", ts: 1, type: "message", data: { text: "did that land", session: "s1" } },
      }),
    });
    expect(client.getSnapshot().pending).toEqual([]);
    client.disconnect();
  });

  test("no credential is an auth refusal, named as such", () => {
    const { client, sockets } = harness({ controlToken: null });
    client.connect();
    sockets[0]?.close();
    expect(client.getSnapshot().connectionIssue).toBe("auth");
    expect(client.getSnapshot().error).toContain("control credential");
    client.disconnect();
  });

  test("repeated pre-open refusals with a credential read as auth, one does not", async () => {
    const { client, sockets } = harness();
    client.connect();
    sockets[0]?.close();
    expect(client.getSnapshot().connectionIssue).toBeNull();
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      sockets[sockets.length - 1]?.close();
    }
    expect(client.getSnapshot().connectionIssue).toBe("auth");
    expect(client.getSnapshot().error).toContain("credential may have changed");
    client.disconnect();
  });
});

describe("deep_link frames", () => {
  test("a forwarded link parses, and a relaunch is link null", () => {
    expect(parseFrame(JSON.stringify({ t: "deep_link", link: "roan://session/abc" }))).toEqual({
      t: "deep_link",
      link: "roan://session/abc",
    });
    expect(parseFrame(JSON.stringify({ t: "deep_link", link: null }))).toEqual({
      t: "deep_link",
      link: null,
    });
  });

  test("a non-string link is refused", () => {
    expect(parseFrame(JSON.stringify({ t: "deep_link", link: 42 }))).toBeNull();
  });
});
