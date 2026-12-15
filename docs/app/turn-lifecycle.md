# The turn lifecycle

A turn is the work between the user pressing enter and the agent answering. In
the chain it is also a lock: one `turn_start` and one `turn_end` from the same
node, with only that node appending in between. This page follows one turn
through the code and says where the code stops short.

## 1. Two things called `turn_end`

| Name | Where | What it is |
| --- | --- | --- |
| `AgentEvent` `turn_end` | `src/types.ts`, emitted in `src/agent.ts` | The core saying "the loop is done", carrying `steps` and why it stopped (`completed`, `budget`, `interrupted`, `watchdog`, `empty`, `overflow`, `released`). |
| chain event `turn_end` | `src/turn/lock.ts` (in `release`) | The lock being released. This is the one that goes into the chain, carrying the reason plus the turn's usage and cost when reported. |

`src/daemon/turn-runner.ts` handles all six `AgentEvent` variants:
`assistant_text` and `reasoning` stream live to windows and accumulate into
`assistant` / `reasoning` chain events, `tool_start`/`tool_end` become
`tool_call`/`tool_result`, `error` becomes an `error` event, and the core's
`turn_end` reason rides on the chain `turn_end` that releases the lock.

## 2. From a typed message to `runTurn`

1. **The app sends an `append` frame** on the credential-gated control socket:
   `{ t: "append", event: { id?, data: { text, session?, image? } } }`. Only
   the text (non-blank), session, image and echo id are read; the daemon
   writes the event itself. This socket never replicates.
2. **The daemon stores the message.** `runMessage` (`src/daemon/turns.ts`)
   resolves the conversation, appends the `message` event with the client's
   id as the echo id, broadcasts it to every open window, and starts the turn.
3. **A second message mid-turn** does not start a second turn: it steers the
   running turn or queues behind it (`queue` frames show the queue), and a
   message for another conversation waits its turn. `cancel_turn` aborts the
   running turn and any waiting question/approval.
4. **`runTurn` takes the lock** (`src/daemon/turn-runner.ts`). The turn runs in
   the daemon process that received the text, on `paths.syncedWorkspace` as
   `cwd`. Nothing forwards it to another machine.
5. **History is replayed** for that conversation only (`sessionMessages`),
   compacted past a threshold into a digest, with `@file`/`@node:path`
   mentions expanded and slash commands resolved by the daemon.

## 3. The one-writer lock

`src/turn/lock.ts` is a pure fold over the chain tail plus one
compare-and-append. It has no clock of its own and does not touch the store
beyond `tail` and `append` (`TurnStore` in `src/turn/types.ts`).

**`deriveTurnState(events, { ttlMs, now })`** sorts the tail by `seq` and:

- `turn_start` opens a turn for its sender. A later `turn_start` supersedes an
  earlier one — that is how an expired turn is reclaimed.
- `turn_end` closes the turn only if `event.node` is the current owner. A
  foreign `turn_end` is ignored, so a stray event cannot release someone else's
  lock.
- Any other event from the owner updates `lastActivityAt`; events from other
  nodes do not.
- With `ttlMs` set, an open turn whose `now - lastActivityAt >= ttlMs` is
  reported as `{ open: false, expired: true }` rather than open. Default TTL is
  `DEFAULT_TURN_TTL_MS`, five minutes.

**`acquire(store, chain, node)`** reads the tail (default 1,000 events) and
derives the state. **It does not throw on a busy chain**: it returns
`{ state: "busy", owner, startedAt, lastActivityAt, expiresAt }`. If no turn is
open it compare-appends a `turn_start` with `data: { ttlMs }` at
`nextSeq(tail)`. If the store rejects that because the head moved, it retries —
three attempts by default — and then throws
`TurnLockError("append-conflict", ...)`. Argument and tail checks (`assertName`,
`assertTailBelongsToChain`, `validateEvent`) raise `TurnLockError` with
`invalid-argument`, `wrong-chain` or `bad-event`.

**`release(store, chain, node)`** re-derives the state and appends `turn_end`
with `reason: "released"`. It throws `no-open-turn` when nothing is open and
`not-turn-owner` when someone else holds it; the chain is left untouched. An
owner whose turn merely expired may still close it, provided nobody reclaimed
it.

### What a second turn sees

In `src/daemon/turn-runner.ts` the busy result becomes an event, not a thrown
error — `append({ type: "error", data: { message: lock.owner + " is already
working on this chain" } })` — and the function returns. The second turn writes
one `error` event and no `turn_start`. Two nodes that read the same tail and both
try are separated the same way: one wins the `seq`, the other's `append` raises
`SeqConflictError`, the tail is re-read, and the loser now sees the winner's open
turn and reports busy. That is the whole mechanism; there is no queue, no wait
and no retry interval.

## 4. Cancellation

`src/turn/cancel.ts` defines `CancelToken`, deliberately inert — no timer, no
clock, no I/O:

- `cancel(reason)` validates a non-empty reason, records the **first** one, and
  ignores later calls. The reason is set before listeners run, so a listener
  already sees `isCancelled === true`.
- `onCancel(listener)` returns an unsubscribe. A listener registered after
  cancellation is called immediately with the stored reason and the unsubscribe
  is a no-op, so there is no check-then-subscribe gap.
- Listeners run once, in registration order, then are dropped. A throwing
  listener does not stop the others; the first failure is rethrown afterwards as
  an `AggregateError`.
- `throwIfCancelled()` throws `Error("operation cancelled: <reason>")` with the
  reason verbatim.

**Where it is observed today:** `CancelToken` itself still has no caller —
cancellation runs on a plain `AbortSignal`, end to end. The composer's Stop
sends `cancel_turn`; the daemon aborts the turn's controller, which reaches
the provider request, the retry loop, each `ToolContext`, and any waiting
`ask_user`/approval, and the chain `turn_end` records `interrupted`. Stopping
the daemon is no longer the only way to stop a turn.

## 5. Where errors become events

The convention from `AGENTS.md`: throw an `Error` that says what failed; the
caller turns it into an event; the core never prints. On the turn path:

- **Provider/model failure.** Busy providers retry (`Retry-After` honoured),
  a silent one trips the stall watchdog, an empty answer is retried once, and
  a configured fallback model is tried once after a failure that produced
  nothing. What still fails becomes an `error` event naming the reason.
- **Tool failure is not an `error` event.** `agent.ts` catches a tool throw,
  sets `ok: false`, and returns the message as the tool's output. It reaches the
  chain as a `tool_result` and goes back to the model; the turn continues. A
  tool name the model invented — or a deferred tool it has not loaded through
  `tool_search` yet — is answered with that instruction instead of running.
- **Lock failure while busy** becomes an `error` event as shown in §3.
- **`acquire`/`release` throwing** (`append-conflict`, `bad-event`) is only
  partly covered: `acquire` runs *before* `runTurn`'s `try`, so a throw there
  escapes the function and, since `main.ts` discards the promise, becomes an
  unhandled rejection. The `finally` swallows a failing `release` on purpose
  ("the turn already ended or was reclaimed"), so broken cleanup leaves no trace.

Nothing on this path calls `console.log`: the core emits events, and the daemon
keeps its startup and fatal lines on `process.stderr` in `src/daemon/main.ts`.

## 6. Not built yet

- **`CancelToken` as the mechanism.** Cancellation is live via `AbortSignal`
  (above); the token module remains uncalled.
- **Mid-flight expiry.** The TTL is only read inside `acquire` and `release`.
  A turn that hangs past five minutes keeps running (the stall watchdog covers
  a silent provider, not a hung tool); the reclaim only happens when the
  *next* turn tries to acquire.
- **Conflict semantics.** Two nodes appending at the same `seq` while
  partitioned can end in different order; the decision is the owner's
  (`docs/manager/truth.md` §1.7) and its integration test is skipped.
