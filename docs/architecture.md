# Architecture

Four layers: one talks to the user's screen, three do not. This page describes
what `src/` implements today; where the code is thinner than `PLAN.md`, the
sentence names the half that exists. Every device runs the same stack; there
is no center to draw in the middle:

```mermaid
flowchart TB
  subgraph device["One device (PC, server or phone — all equal)"]
    shell["Shell: Tauri desktop / Android libnode<br/>one web UI codebase, bundled in the app"]
    daemon["Daemon (src/daemon/)<br/>boot · turns · requests · replication<br/>peers · relay · invites · control socket"]
    core["Core loop (src/agent.ts)<br/>model → tool → model, AgentEvent out"]
    chain[("Chain store (src/chain/)<br/>SQLite state/chain.db, append-only")]
    env["Env + synced-workspace<br/>(~/.Roan, travels as chain events)"]
    shell -- "control frames on /ws<br/>(docs/api.md)" --> daemon
    daemon --> core
    daemon -- "append / read" --> chain
    daemon -- "publish / adopt" --> env
    core -- "provider call, key from env" --> provider["Model provider"]
  end
  subgraph peer["Another device, same stack"]
    peerDaemon["Its daemon + its copy of the chain"]
  end
  daemon <-- "peer frames on /peer: hello / events / append<br/>delegated tool_call / tool_result events<br/>(docs/protocol.md, direct over Tailscale/LAN)" --> peerDaemon
```

The turn runs in the daemon of the device where the user typed; the chain —
not any machine — is what every device holds in full. A device that is off
catches up from any peer when it returns.

The product system the app presents — Chat / Ideas / Goals / Library
sections, main chat + side chats in the left shelf, Muse-layout
chat surface at compact density, head-chat orchestration with
background subagents, durable board and scheduled work, over this
center-less peer stack — is specified in `app/muse-like-system.md`,
including what is missing. This page describes the stack underneath.

## The four layers

**Core.** `src/agent.ts`, `src/types.ts`, `src/tools.ts`, `src/provider.ts`. Owns
the `model → tool → model` loop for one turn: `Agent` takes a provider config
(plus an optional fallback tried once), a tool list, a system prompt, a `cwd`,
an optional history and an optional `onEvent`, and `send()` replays at most
`maxSteps` model calls, default 24 (plus a grace call at the budget), stopping
when the model returns no tool calls. Requests retry with `Retry-After`
honoured, a stall watchdog aborts a silent provider, and an empty answer is
retried once before it is reported. It imports nothing from `src/chain/` or
`src/sync/`, and nothing that renders.

**Chain.** `src/chain/store.ts`. Owns ordering and durability: one SQLite file
holds every chain on the node, and an event is a row whose position is `seq`.
`EventStore` appends (single and batch, idempotent by id) and reads
(`read`, `readTypes`, `readContaining`, `eventById`, `idAt`, `head`,
`chains`, `integrity`) — no update, no delete.

**Sync / transport.** `src/sync/replicate.ts` against the interfaces in
`src/sync/types.ts`. Owns catch-up and live fan-out between one local store and one
peer: a `hello` carries `chain`, `node` and `haveSeq`, the node behind answers with
the events after `haveSeq`, and each later append goes out as an `append` frame. It
never opens a socket; the transport is only `send`, `close`, `onMessage`, `onClose`.

**App.** The daemon, split across `src/daemon/main.ts` (boot),
`turns.ts` (turn assembly), `requests.ts` (control request handlers, with
`connector-frames.ts` / `memory-frames.ts` / `skill-frames.ts` /
`voice-frames.ts`), `replication.ts` and `peers.ts` (peer links),
`relay.ts` (delegated tools), `invites.ts` + `peer-authorize.ts` (who may
sync), `env-sync.ts`, `workspace-sync.ts`, `state.ts`, `context.ts`,
`control.ts` + `control-http.ts` (the one port: UI, `/ws`, `/peer`, `/log`,
`/healthz`, pairing, deep-link forwarding, inbound webhook) and
`turn-runner.ts`. Owns identity, paths, the local socket the UI talks to, and
one turn's execution: the control server appends the user's message and calls
`runTurn`, which takes the turn lock, replays the chain into the core and
appends what the turn produces. The control socket requires the per-device
credential in `secrets/control-token` (see `docs/security.md`). The shells
are `src-tauri/` (desktop, daemon as sidecar; Android, daemon in-process via
libnode in a foreground service) around the one `web/` UI.

## The boundary

The only thing that leaves the core is the `AgentEvent` union in `src/types.ts`,
six variants: `assistant_text`, `reasoning`, `tool_start`, `tool_end`, `error`,
`turn_end` (the last carrying the step count and why the loop stopped).
`agent.ts` emits those through `onEvent` and returns the last assistant text;
it has no other output channel and no reference to a UI.
`src/daemon/turn-runner.ts` turns that stream into chain events: `tool_start`
to `tool_call`, `tool_end` to `tool_result`, `error` to `error`, accumulated
`reasoning` to a `reasoning` event, and accumulated `assistant_text` into the
single `assistant` event appended when the turn ends; text and reasoning also
stream live to connected windows. The core's `turn_end` reason and the turn's
usage/cost ride on the chain `turn_end` that releases the lock.
Because the boundary is one event union, another front end consumes the same
stream unchanged.

## The chain guarantee

**Append-only.** `append` is the only write; the schema has no update path and
the module comment says events are immutable. That matches the code.

**Contiguous `seq`.** `seq` is allocated inside a `BEGIN IMMEDIATE` transaction
as `MAX(seq) + 1` for that chain, so the store cannot hand out a gap or the same
number twice. `(chain, seq)` is the primary key. A remote event reaches `append`
only at exactly `head() + 1`; anything further ahead is buffered in `replicate.ts`
until the gap closes, and a buffer over 10,000 ahead fails the session.

**Idempotent append.** `(chain, id)` is unique. Appending an id the chain already
holds writes nothing and returns the stored event, so a retry or duplicate frame
is a no-op and the first write wins.

**One writer per turn.** The turn is a lock in the chain, not a process owner:
`src/turn/lock.ts` folds the tail into a state from `turn_start`/`turn_end` and
the owner's other events. `acquire` compare-appends `turn_start` at the next
`seq`; if another node won that `seq`, the store raises `SeqConflictError`, the
tail is re-read and the loser gets `busy`, not a second turn. `runTurn` turns
`busy` into an `error` event naming the owner; `release` refuses anyone but the
owner. A turn with no owner activity for the TTL — five minutes by default — is
abandoned and may be superseded.

**Conflicts are not resolved by picking a side.** If two nodes hold different
ids at the same `seq`, each keeps its own event where it is and rebases the
other branch behind its head, so every event survives on every node — in
mirrored order (the honest price of two writers on one append-only line;
whether that mirror is final is the owner's open decision, S50 in
`docs/manager/truth.md`). Nothing overwrites a local event and the link stays
live; `docs/protocol.md` has the full rule.

## Where a turn runs, where tools run

A turn runs on the node whose app received the text. `control.ts` appends the
`message` event and calls `runTurn` in that same daemon process; nothing forwards
a turn to another machine to execute it there.

Tools run in that same process, inside the loop — every call first passes the
guard (`src/tools/guard.ts`): the owner's policy `decide()`, the dangerous-shell
classifier, the pre-write secrets scan, approval rules, the per-tool rate
limit, dry-run previews on approval cards, untrusted marking of web output,
hooks, and the audit log. Past 20 tools only the core set carries a full
schema; the rest are loaded through `tool_search` (deferred schemas). The
built-ins start with `read_file`, `write_file`, `list_dir` and `run_shell`
from `src/tools.ts`, and the daemon registers the rest (file tools, process,
browser, computer, MCP, plugins, research, generation, webhooks, connectors,
delegate, memory/skills, git). A failing tool becomes `tool_end` with
`ok: false`; its message returns to the model and the turn continues.

The distributed half is wired, narrowly. `run_on_node` appends a delegated
`tool_call` event naming the executor; replication carries it (transitively,
so a partial mesh still delivers), the target serves it through the same
guard — a relayed call is re-checked on the executor, hard refusals survive —
and answers with a delegated `tool_result` event. Only `read_file`,
`write_file`, `list_dir`, `run_shell`, `stat` and `hash` are delegable; an
addressed `@node:path` mention is fetched the same way. The `tool_req` /
`tool_res` wire frames exist in the codec but nothing produces them today
(`docs/protocol.md`). That is the explicit addressing path — an ordinary tool
call still runs on the turn's node, which is the open half of AGENTS.md
rule 5. The daemon mounts the peer listener on `/peer` of its one port
(`src/daemon/peers.ts`) and dials joined peers, with Tailscale discovery;
sync runs through `replicate()` over those links, one live link per peer.

## Joining a chain

**Creating** calls `createIdentity` (`src/daemon/identity.ts`), which writes a
`nodeId`, a `chainId` and this device's own 32-byte secret. Creating twice
answers the existing chain instead of minting a second. Invites are minted
explicitly (`invite_create`): a one-time v3 code carrying the chain id, an
invite id + secret (only its hash enters the chain, with a 15-minute expiry),
every dialable host, the one port, and the head the inviter holds — no
chain-wide token, and reading state never mints one.

**Joining** decodes that code, creates a fresh local `nodeId` with its own
device secret, keeps the code's `chainId`, saves the identity, opens the
store, starts replication and dials every host in the code; the peer hello
redeems the invite and registers the secret's hash (`device_credential`)
before any chain data flows. Revoking a device (`node_revoke`) refuses its
hello from then on and cuts its live links. Join adopts: nothing local is
merged in or pushed up; the chain's history, env and synced workspace arrive
through sync and are applied before this device publishes its own env.
Joining a *different* chain while already on one is refused — leave first,
which archives the old identity and database under timestamped names.

**Parking before replacing.** `src/env/apply.ts` makes the local env exactly the
chain's env: it parks the current env with `parkEnv`, writes the snapshot's
entries, reads them back and compares hashes — a mismatch is an error, not a
success; applying the same snapshot twice is a no-op. `parkEnv`
(`src/env/park.ts`) moves the previous env to `~/.Roan/workspace/parked/<timestamp>/`
with a `park.json` manifest; it moves, never deletes, and returns `null` when there
was nothing to park. Only paths named in `src/env/types.ts` are touched: the
root files (`AGENTS.md`, `IDENTITY.md`, `SOUL.md`, `USER.md`, `MEMORY.md`,
`config.json`, `cron.json`, `hooks.json`, `providers.json`, `policy.json`,
`webhooks.json`, `generate.json`, `github.json`, `web.json`) and `memory/`, `skills/`,
`mcp/`, `imported/`. `secrets/`, `state/`, `workspace/` and
`synced-workspace/` fall outside that set.

**Only a new chain seeds.** The env loop (`src/daemon/env-sync.ts`) publishes
this device's env as an `env` event when its hash changes and adopts a newer
snapshot from the chain — on join, after replication has had a moment to hand
the chain over, so a joiner adopts before it publishes. A joining device's
local env is parked by that adoption, never merged or pushed up.
