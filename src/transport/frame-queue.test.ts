import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BoundedFrameQueue } from "./frame-queue.js";

describe("bounded frame queue", () => {
  it("capacity must be a positive integer", () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      assert.throws(
        () => new BoundedFrameQueue(bad, () => undefined),
        /queue capacity must be a positive integer/,
        String(bad),
      );
    }
  });

  it("delivers buffered items in order, then waits", async () => {
    const queue = new BoundedFrameQueue<string>(4, () => undefined);
    assert.equal(queue.push("a"), true);
    assert.equal(queue.push("b"), true);
    assert.equal(queue.size, 2);
    assert.deepEqual(await queue.next(), { done: false, value: "a" });
    const waiting = queue.next();
    assert.deepEqual(await waiting, { done: false, value: "b" });
    const pending = queue.next();
    queue.push("c");
    assert.deepEqual(await pending, { done: false, value: "c" });
    assert.equal(queue.size, 0);
  });

  it("a full queue refuses and reports overflow instead of buffering", async () => {
    let overflows = 0;
    const queue = new BoundedFrameQueue<number>(2, () => {
      overflows += 1;
    });
    assert.equal(queue.push(1), true);
    assert.equal(queue.push(2), true);
    assert.equal(queue.push(3), false);
    assert.equal(overflows, 1);
    assert.equal(queue.size, 2);
    // Draining one slot makes room again.
    assert.deepEqual(await queue.next(), { done: false, value: 1 });
    assert.equal(queue.push(3), true);
  });

  it("a waiting reader is served directly even at capacity 1", async () => {
    const queue = new BoundedFrameQueue<string>(1, () => {
      throw new Error("must not overflow while a reader waits");
    });
    const pending = queue.next();
    assert.equal(queue.push("x"), true);
    assert.deepEqual(await pending, { done: false, value: "x" });
  });

  it("close ends pending and future reads; buffered items still drain first", async () => {
    const queue = new BoundedFrameQueue<string>(4, () => undefined);
    queue.push("kept");
    queue.close();
    assert.equal(queue.push("late"), false);
    assert.deepEqual(await queue.next(), { done: false, value: "kept" });
    assert.deepEqual(await queue.next(), { done: true, value: undefined });
    queue.close(); // idempotent

    const waiting = new BoundedFrameQueue<string>(1, () => undefined);
    const pending = waiting.next();
    waiting.close();
    assert.deepEqual(await pending, { done: true, value: undefined });
  });

  it("fail rejects a pending reader once; later reads are done, not rejected again", async () => {
    const queue = new BoundedFrameQueue<string>(2, () => undefined);
    const pending = queue.next();
    queue.fail(new Error("peer gone"));
    await assert.rejects(pending, /peer gone/);
    assert.deepEqual(await queue.next(), { done: true, value: undefined });
    assert.equal(queue.push("late"), false);
  });

  it("fail with no reader makes the next read reject once, then done", async () => {
    const queue = new BoundedFrameQueue<string>(2, () => undefined);
    queue.fail(new Error("peer gone"));
    await assert.rejects(queue.next(), /peer gone/);
    assert.deepEqual(await queue.next(), { done: true, value: undefined });
    queue.fail(new Error("again")); // first failure wins, no second rejection
    assert.deepEqual(await queue.next(), { done: true, value: undefined });
  });

  it("items buffered before a failure drain before the error surfaces", async () => {
    const queue = new BoundedFrameQueue<string>(4, () => undefined);
    queue.push("a");
    queue.fail(new Error("peer gone"));
    assert.deepEqual(await queue.next(), { done: false, value: "a" });
    await assert.rejects(queue.next(), /peer gone/);
    assert.deepEqual(await queue.next(), { done: true, value: undefined });
  });

  it("for-await ends on close and on return()", async () => {
    const queue = new BoundedFrameQueue<number>(4, () => undefined);
    queue.push(1);
    queue.push(2);
    queue.close();
    const seen: number[] = [];
    for await (const item of queue) seen.push(item);
    assert.deepEqual(seen, [1, 2]);

    const early = new BoundedFrameQueue<number>(4, () => undefined);
    early.push(1);
    early.push(2);
    const first: number[] = [];
    for await (const item of early) {
      first.push(item);
      break;
    }
    assert.deepEqual(first, [1]);
    assert.equal(early.push(3), false);
  });
});
