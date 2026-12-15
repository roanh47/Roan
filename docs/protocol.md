# Protocol

Two nodes exchange JSON frames, one object per message, one chain per session,
on the `/peer` upgrade of the daemon's one port. `src/protocol/` is the frozen
contract; `src/transport/` is the socket half (its own frame types and a
stricter parser, below), `src/sync/replicate.ts` is the loop that applies it,
and `src/daemon/peers.ts` + `peer-authorize.ts` decide who may sync at all.
`encodeFrame` validates and returns one JSON line without a newline;
`decodeFrame` parses then validates. Both throw `ProtocolError` (`code`,
`path`, `detail`). Validators drop unknown fields on frames, but an event
envelope's unknown fields — and an event type this build does not know — are
preserved verbatim: a newer device's event syncs through an older one and
waits in the chain for a build that understands it, instead of wedging
replication. Replication reports `bad-frame`, `chain-mismatch`,
`version-mismatch`, `invalid-event` or `store-hole` as a `SyncError`.

`node scripts/check-docs.mjs` extracts every frame and event type below from
`src/protocol/validate.ts` and fails when one is undocumented or a documented
one does not exist.

## Event

| Field | Rule |
| --- | --- |
| `v` | Literal `1`; anything else is rejected. |
| `chain` | Non-empty string. An `events` frame may not mix chains. |
| `seq` | Safe integer `>= 1`, assigned by the writer of the current turn. |
| `id` | Non-empty string, globally unique. Same `seq` means same `id`. |
| `node` | Non-empty string: the event's author. |
| `ts` | Safe integer `>= 0`, Unix ms, at most 253402300799999 (9999-12-31). |
| `type` | One of the 38 event types below. An unknown type token is preserved, not rejected (above); a type that is not even a token (a letter, then letters/digits/`_`/`.`/`-`, at most 64 chars) is corruption. |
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
| `message` | `{ text, session?, image?, images?, attachments?, typed? }` | User input; empty text is not replayed. `typed` is the slash line as typed when a saved command expanded it. |
| `assistant` | `{ text: string, session? }` | Final answer only; stream deltas are not events. |
| `tool_call` | `{ name, args }`, or delegated `{ delegated: true, requestId, from, target, tool, args }` | A turn's own call: `args` is the model's raw JSON **string**. A delegated call (the relay, below) carries `args` as an object and names its executor. |
| `tool_result` | `{ name, ok, output }`, or delegated `{ delegated: true, requestId, from, target, tool, ok, output }` | `output` may be empty. Only the addressed node's own delegated result counts; `event.node` must be the target. |
| `error` | `{ message: string }` | Provider, tool or lock failure. |
| `turn_start` | `{ ttlMs: number }` | Opens a turn owned by `event.node`. |
| `turn_end` | `{ reason, usage? }` | Only the owner may close; `reason` is one of `completed`, `budget`, `interrupted`, `watchdog`, `empty`, `overflow`, `released`. |
| `env` | `{ snapshot }`, or a skill-proposal decision `{ kind, id, status?, name?, description?, body? }` | The env snapshot, written by `src/daemon/env-sync.ts` when the env hash changes and adopted by peers. Skill proposals ride this type too (`src/skills/fold.ts`): approval carries the approved text so every device folds the same skill. |
| `session` / `session_title` | `{ id, title?, archived?, deleted?, branchOf?, ephemeral? }` / `{ session, title }` | Conversation lifecycle and rename. |
| `checkpoint` | `{ label, session? }` | A named rewind point. |
| `workspace` / `blob` | file content / base64 chunk | `synced-workspace/` travelling as events. |
| `node` / `node_remove` | `{ node, name, host, port }` / `{ node, by }` | The device roster. A remove is a tombstone ("nobody heard from it"): re-announcing brings the device back. |
| `node_revoke` | `{ node, by }` | A device taken out for good: peers refuse its hello and cut its live links; it returns only as a new device through a fresh invite. |
| `invite_create` / `invite_revoke` / `invite_redeem` | `{ id, secretHash, expiresAt, by }` / `{ id, by }` / `{ id, node }` | One-time invites. Only the secret's hash is ever in the chain; an invite is dead after one redemption, on revocation, or at expiry (15 minutes). |
| `device_credential` | `{ node, secretHash }` | A device's own secret, registered by hash when its invite is redeemed. The secret itself lives in that device's `secrets/` and never travels. |
| `mcp_server` | server shape + enabled | MCP definitions in the chain. |
| `tool_rule` / `tool_approval` / `approval_request` | policy / decision / question | Tool rules, learned approvals, pending questions. |
| `goal` / `goal_update` | standing order / status | Goals. |
| `memory` | `{ kind: "memory_candidate", id, text, source, status }` or `{ kind: "memory_decision", id, decision, text? }` | Auto-memory: a candidate is synced to every device and remembered by none until the owner approves it (edited text rides the decision). |
| `plan_mode` / `session_model` | per-conversation switches | Plan mode; per-conversation model. |
| `todo` | task list | The agent's task list per conversation. |
| `cron_job` | schedule, or a firing claim | Scheduled tasks; a firing is claimed before the turn runs. |
| `command` | `{ name, prompt, tombstone? }` | The owner's slash commands. |
| `reasoning` | `{ text, session? }` | What the model thought; shown folded, never replayed. |
| `device_grant` / `device_result` | grant / outcome | Device control between own nodes. |
| `probe` | `{ id, at, by }` | The sync self-test. |
| `compaction` | `{ session, summary, covers, tokensBefore, tokensAfter }` | A manual /compact: the summary replaces the first `covers` messages in later requests; the messages stay. |
| `webhook` | `{ source, event, receivedAt, session, payload }` | A signed inbound webhook (`POST /webhook`, `docs/api.md` §1), stored before its turn runs. |

## Frames

| `t` | Shape | Version |
| --- | --- | --- |
| `hello` | `{t, v, chain, node, haveSeq, inviteId?, inviteSecret?}` | Own `v`. The invite pair rides only a joining device's hello, until its own credential is registered. |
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
- `tool_req` / `tool_res` — defined in the codec and both parsers (`call`
  correlation id, `node` executor, `args` a plain JSON object; `ok` boolean,
  `output` any string up to 15,000,000 characters), and replication ignores
  them rather than treating them as errors — but **nothing produces or
  consumes them today**. The relay that exists is chain-mediated:
  `run_on_node` appends a delegated `tool_call` event (above), replication
  carries it — transitively, so a partial mesh A–B–C still delivers — the
  addressed node re-checks it through its own guard (hard refusals survive;
  an `ask` becomes allow, since nobody is sitting there) and answers with a
  delegated `tool_result` event. Only `read_file`, `write_file`, `list_dir`,
  `run_shell`, `stat` and `hash` are delegable, a request already answered is
  never run twice, and the answer survives a disconnect because it is in the
  chain, not on a socket. An addressed `@node:path` mention rides the same
  relay. The frames stay in the contract so an older peer sending one is
  ignored, not an error.
- `device_req` — one allowlisted read-only command for another of the owner's
  nodes; the target runs it only under a `device_grant` and answers with a
  `device_result` chain event.

All names (`chain`, `node`, `id`, `call`, `tool`) are non-empty strings;
`haveSeq` and `ts` are safe integers `>= 0`; `seq >= 1`. `encodeFrame` also
rejects values that cannot be serialised.

## Who may sync

The upgrade presents a bearer token; the first `hello` decides the rest
(`src/daemon/peer-authorize.ts`, order matters):

1. A revoked node (`node_revoke`) is refused, whatever it presents.
2. A registered device secret matching its `device_credential` hash admits
   that node.
3. A joining device presents `inviteId` + `inviteSecret` in its hello and
   its own new device secret as the bearer token. A live invite is redeemed
   and the credential registered — `invite_redeem` + `device_credential`
   events — before any chain data flows. Failed invite attempts are
   rate-limited per source (10 in 5 minutes). Refusals close with `4402`
   when an invite was presented, `4401` otherwise.
4. Migration only: the pre-invite shared chain token still admits a known
   node that has not registered its own secret in this copy of the chain
   yet; a peer that has seen the registration refuses it for that node.

Close codes are part of the transport contract (`src/transport/protocol.ts`):
`4400` bad frame, `4401` unauthorized, `4402` invite refused, `4403` chain
mismatch, `4408` handshake timeout, `4426` version mismatch, `4429` receiver
too slow, `4430` duplicate live link (not terminal: the refused side waits
and retries, so it can take over if the live link dies). One link per peer:
a device dials every route in its invite and the duplicates stand by.

## Version rule

- The wire has exactly one version: the literal number `1`, required at
  `hello.v` and every `Event.v`. `assertProtocolVersion` compares with `!==` —
  no negotiation, range or downgrade, so any bump breaks every older peer.
- Frames carrying events inherit the event version; `tool_req`/`tool_res` have
  none and are valid only inside a session that already agreed on one.
- Rejection is `unsupported_version` (`ProtocolError`) in the codec,
  `version-mismatch` (`SyncError`) in replication, and close code `4426` in
  `src/transport`.
- There is no second version scheme: `src/version.ts` is the product
  version (semver compare for the updater), not a wire handshake. Do not
  confuse it with the wire `v`.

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
  `seq`, an `events` frame over 1000 events, or a gap buffered past
  `MAX_PENDING = 10_000` events / 64 MiB of pending bytes all set status
  `failed`, emit a `SyncError`, and close the transport. An unknown event
  type is **not** corruption (above): it is stored and forwarded verbatim. A reconnect starts from the hello again; events
  buffered behind a gap when a peer drops are discarded and re-fetched
  that way. A send that throws on a closing socket is logged, never
  propagated to the writer whose event is already durable.

## Bounds and helpers

`src/protocol/redact.ts` scrubs credentials from text that is about to be
logged or shown; it is opt-in — the codec enforces no redaction, and its only
size cap is the `tool_res` output bound above. Catch-up batches are at most
200 events per `events` frame as sent (`sendSince` in `replicate.ts`), while
receivers accept up to 1000. Replication remembers 2048 remote ids to
suppress echoes. `src/transport/parse.ts` is a second, stricter parser
(512-character names, non-empty `events`, 1000 events by default,
`seq >= 1`, integer `ts` in range, `device_req` resolved against the
allowlist at parse time); `src/protocol` wins where they disagree, and both
preserve unknown event types and envelope fields.
