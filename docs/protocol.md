# Protocol

Two nodes exchange JSON frames, one object per message, one chain per session.
`src/protocol/` is the frozen contract; `src/sync/replicate.ts` is the loop that
applies it. `encodeFrame` validates and returns one JSON line without a
newline; `decodeFrame` parses then validates. Both throw `ProtocolError`
(`code`, `path`, `detail`), and validators drop unknown fields. Replication
reports `bad-frame`, `chain-mismatch`, `version-mismatch`, `invalid-event` or
`store-hole` as a `SyncError`.

## Event

| Field | Rule |
| --- | --- |
| `v` | Literal `1`; anything else is rejected. |
| `chain` | Non-empty string. An `events` frame may not mix chains. |
| `seq` | Safe integer `>= 1`, assigned by the writer of the current turn. |
| `id` | Non-empty string, globally unique. Same `seq` means same `id`. |
| `node` | Non-empty string: the event's author. |
| `ts` | Safe integer `>= 0`, Unix ms. |
| `type` | One of the 31 names below. Unknown types are rejected. |
| `data` | Required, any JSON value: finite numbers, no cycles, no `undefined`. |

In an `events` frame, seqs must strictly increase and all events must share one
chain. The frame may be empty in `src/protocol`; `src/transport/parse.ts`
rejects an empty list. The codec does not check contiguity; replication buffers
gaps.

## Event types and payloads

`data` is opaque to transport and storage; the shapes below are what current
producers write and consumers read. Only `message`, `assistant` and
`tool_result` are replayed into model history.

| `type` | `data` | Notes |
| --- | --- | --- |
| `message` | `{ text: string }` | User input; empty text is not replayed. |
| `assistant` | `{ text: string }` | Final answer only; stream deltas are not events. |
| `tool_call` | `{ name: string, args: string }` | `args` is the model's raw JSON **string**, not an object. |
| `tool_result` | `{ name: string, ok: boolean, output: string }` | `output` may be empty. |
| `error` | `{ message: string }` | Provider, tool or lock failure. |
| `turn_start` | `{ ttlMs: number }` | Opens a turn owned by `event.node`. |
| `turn_end` | `{ reason, usage? }` | Only the owner may close; `reason` is one of `completed`, `budget`, `interrupted`, `watchdog`, `empty`, `overflow`, `released`. |
| `env` | `{ snapshot }` | The env snapshot; written by `src/daemon/env-sync.ts` when the env hash changes, adopted by peers. |
| `session` / `session_title` | `{ id, title?, archived?, deleted?, branchOf?, ephemeral? }` / `{ id, title }` | Conversation lifecycle and rename. |
| `checkpoint` | `{ label, session? }` | A named rewind point. |
| `workspace` / `blob` | file content / base64 chunk | `synced-workspace/` travelling as events. |
| `node` / `node_remove` | announcement / `{ node, by }` | The device roster. |
| `mcp_server` | server shape + enabled | MCP definitions in the chain. |
| `tool_rule` / `tool_approval` / `approval_request` | policy / decision / question | Tool rules, learned approvals, pending questions. |
| `goal` / `goal_update` | standing order / status | Goals. |
| `memory` | distilled fact | Auto-memory. |
| `plan_mode` / `session_model` | per-conversation switches | Plan mode; per-conversation model. |
| `todo` | task list | The agent's task list per conversation. |
| `cron_job` | schedule, or a firing claim | Scheduled tasks; a firing is claimed before the turn runs. |
| `command` | `{ name, prompt, tombstone? }` | The owner's slash commands. |
| `reasoning` | `{ text, session? }` | What the model thought; shown folded, never replayed. |
| `device_grant` / `device_result` | grant / outcome | Device control between own nodes. |
| `probe` | `{ id, at, by }` | The sync self-test. |
| `compaction` | `{ session, summary, covers, tokensBefore, tokensAfter }` | A manual /compact: the summary replaces the first `covers` messages in later requests; the messages stay. |

## Frames

| `t` | Shape | Version |
| --- | --- | --- |
| `hello` | `{t, v, chain, node, haveSeq}` | Own `v`. |
| `events` | `{t, events: Event[]}` | Each event's `v`. |
| `append` | `{t, event: Event}` | The event's `v`. |
| `tool_req` | `{t, call, node, tool, args}` | None. |
| `tool_res` | `{t, call, ok, output}` | None. |
| `device_req` | `{t, chain, node, command}` | None. |

- `hello` — `haveSeq` is a safe integer `>= 0`; `0` means an empty chain. A
  hello doubles as the catch-up request: the peer answering sends events from
  `haveSeq` onward, including that seq as an anchor, so a different id there is
  detected. A hello from one's own `node` is ignored.
- `events` — catch-up and fan-out batch, applied in order; at most 200 per frame.
- `append` — one new event, sent live. If it does not land at `head() + 1` the
  peer re-sends the series instead of the single event.
- `tool_req` — `call` is the correlation id and must come back on the matching
  `tool_res`; `args` must be a plain JSON object; `node` names the executor.
- `tool_res` — `ok` is a boolean, `output` any string (including `""`).
  `tool_req`/`tool_res` are turn-local, never chained, and replication ignores
  them rather than treating them as errors. `run_on_node` is the producer;
  the executor re-checks the call through its own guard before running it.
- `device_req` — one allowlisted read-only command for another of the owner's
  nodes; the target runs it only under a `device_grant` and answers with a
  `device_result` chain event.

All names (`chain`, `node`, `id`, `call`, `tool`) are non-empty strings;
`haveSeq` and `ts` are safe integers `>= 0`; `seq >= 1`. `encodeFrame` also
rejects values that cannot be serialised.

## Version rule

- The wire has exactly one version: the literal number `1`, required at
  `hello.v` and every `Event.v`. `assertProtocolVersion` compares with `!==` —
  no negotiation, range or downgrade, so any bump breaks every older peer.
- Frames carrying events inherit the event version; `tool_req`/`tool_res` have
  none and are valid only inside a session that already agreed on one.
- Rejection is `unsupported_version` (`ProtocolError`) in the codec,
  `version-mismatch` (`SyncError`) in replication, and close code `4426` in
  `src/transport`.
- `src/protocol/version.ts` defines a separate `major.minor` scheme for a
  handshake that does not exist yet: two digit runs, no leading zeros, each
  `0..999`, `LATEST = 1.0`; `isCompatible(peer, local)` needs equal majors and
  `peer.minor <= local.minor`. It is neither exported by `src/protocol/index.ts`
  nor called anywhere; do not confuse it with the wire `v`.

## Conflict rule

A conflict is the **same chain, same `seq`, different `id`**: two writers
took one place. Nothing is discarded and no side is chosen. Each node keeps
its own event where it is and rebases the other branch behind its head, so
every event survives on every node — in mirrored order, which is the honest
price of two writers on one append-only line. Whether that mirror is the
final semantics is the owner's open decision (S50, `docs/manager/truth.md`
§1.7); the integration test that encodes the old freeze semantics stays
skipped until that call is made.

- Detected in `applyRemote` when `seq <= head` and `idAt(seq) !== id`, when
  the store's `append` reports an existing id, and when two different events
  are buffered for one `seq`. Siblings buffered together are placed by the
  shared `(ts, node, id)` order (`src/sync/order.ts`).
- Same `id` is a duplicate: ignored, never rewritten, whether it arrives
  live, in a batch, out of order, or again after a reconnect.
- On divergence a `ConflictReport` is recorded and `onConflict` fires, the
  link stays live, and the local chain is pushed whole once per session:
  a branch written while the link was down is invisible to the hello
  exchange (the peer ahead only gets asked), and the push is how the peer
  learns it. The peer dedupes by id, so the exchange terminates.
- Corrupted input fails the session, never the daemon: a malformed frame,
  an event with a fractional/negative `ts`, an empty node/type, an unsafe
  `seq`, an `events` frame over 1000 events, a gap buffered past
  `MAX_PENDING = 10_000`, or a store refusal (for example an event type the
  chain does not know) all set status `failed`, emit a `SyncError`, and
  close the transport. A reconnect starts from the hello again; events
  buffered behind a gap when a peer drops are discarded and re-fetched
  that way. A send that throws on a closing socket is logged, never
  propagated to the writer whose event is already durable.

## Bounds and helpers

`event-budget.ts` measures a whole serialised event in UTF-8 bytes and names
its largest field; `size.ts` truncates on code-point boundaries with `…`;
`redact.ts` scrubs credentials. All are opt-in: the codec enforces no size cap
and no redaction. Replication remembers 2048 remote ids to suppress echoes.
`src/transport/parse.ts` is a second, stricter parser (512-character names,
non-empty `events`, 1000 events by default, `seq >= 1`, integer `ts >= 0`); `src/protocol` wins
where they disagree.
