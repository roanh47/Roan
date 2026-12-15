# The daemon

The daemon is the process that owns this machine's chain: it opens the SQLite
store, holds the identity, listens for peers, and runs one turn at a time. It is
not a server in the network sense. Everything below is what `src/daemon/` does
today; section 6 lists what it does not do yet.

## 1. Startup

`src/daemon/main.ts` is the entry point. Three things start it:

- the Tauri desktop shell, as a sidecar (`spawn_daemon` in
  `src-tauri/src/lib.rs`, binary `roan-daemon`; output is forwarded to the
  shell's stderr and the child is killed on window exit);
- the Android service, through `RoanNode.kt`, which sets `ROAN_SHELL=android`
  before handing the event loop to Node;
- `npm run dev` (`tsx src/daemon/main.ts`) on a dev machine.

Start-at-login is a synced setting (`autostart`, default off) applied by
`src/daemon/login-item.ts` — an XDG `.desktop` entry, a LaunchAgent, or the
Windows Run key, pointing at the app executable the shell passes as
`ROAN_APP_EXE`; it is applied at boot, on toggle, and when the setting lands
from another device. (The shell spawns the sidecar itself; the old detached-daemon helper was deleted round 3.) One daemon per home: `main()` takes the pid lock in `state/daemon.lock` (`src/daemon/singleton.ts`) before opening the store; a second copy refuses with the holder named, a stale lock is reclaimed. A systemd unit (`docs/app/webui.md`) remains the server startup.

`main()` runs in this order (`main.ts`, `main()`):

1. `resolvePaths()` and `migrateLegacyHome(paths)` — a pre-capital `~/.roan` is
   renamed to `~/.Roan` once, before anything opens the database.
2. `setWebConfigSource()`, `loadPlugins(paths.home)` — bundled plugins first,
   then `<home>/plugins/<id>/plugin.json`. A broken plugin is reported and
   skipped; boot never depends on one.
3. `migrateStateSplit(paths)` — `workspace/chain.db` (+ `-wal`, `-shm`) moves to
   `state/chain.db` once; `workspace/` becomes the agent's own desk.
4. `ensureBootstrapFiles(paths)` — on a fresh home it writes `SOUL.md`,
   `IDENTITY.md` and `AGENTS.md`, never over an existing file.
5. `ensurePaths(paths)` — creates `home`, `secrets`, `workspace`,
   `synced-workspace`, `state`.
6. `loadSettings(paths)` — provider settings from `config.json`. Every turn
   runs on Roan's own loop (`src/agent.ts`); there is no other engine.
7. The agent's context: `MemoryStore`, `SkillLibrary`, `allTools()` +
   `contextTools()`, and an `McpRuntime`. `agentContext.prompt(cwd)` rebuilds
   the system prompt per turn from `SOUL.md`, the home `AGENTS.md`, the
   project's own instruction files, memory, user profile and the skill
   index. Project instructions are the `AGENTS.md` / `CLAUDE.md` files in
   the synced workspace, loaded nested from the workspace root down to the
   turn's folder (outermost first, `AGENTS.md` before `CLAUDE.md` in one
   folder, capped per file and in total, symlinks skipped —
   `src/context/project.ts`). A project may also ship skills in `skills/`
   at the synced-workspace root; they merge with the home skills and a home
   skill wins a name clash. A conversation's prompt is held still for its
   lifetime, so an edited instruction file is picked up by the next
   conversation.
8. `loadIdentity(paths)` — with `secrets/identity.json` the session is
   `{ identity, store: EventStore.open(paths.database) }`; without it `session`
   stays `null` and `DaemonState.onboarding` is `true`.
9. `startReplication()` (only with a session) — peer listener, discovery, live
   broadcast of events a peer appends.
10. `startEnvLoop()`, `startWorkspaceLoop()`, `startCron()` (only with a
    session) — the three timers that keep this copy equal to the chain.
11. `startControlServer({ port, host, ... })` — one HTTP server on one port
    (bound to every interface by default, `ROAN_HOST` narrows it) that serves
    `web/dist`, upgrades `/ws` to the control socket (per-device credential
    required) and carries `/peer` for sync (chain token required).
12. Peer sync is mounted on that same server (`/peer`), then one line to
    stderr: `roan daemon: waiting for a chain (port N, http://host:N)` or
    `roan daemon: chain …, node …, port N (http://host:N)`.

### The one port

There is one listener. `http://host:PORT/` is the built UI, `/ws` is the
control socket, `/peer` is peer sync, `/log` is the daemon's own output and
`/healthz` answers whether the UI was built. Nothing else opens a socket: no
webui proxy process, no log server, no second peer port.

| variable | default | meaning |
| --- | --- | --- |
| `ROAN_PORT` | `6769` | the one port (alias: `ROAN_CONTROL_PORT`) |

| `ROAN_HOST` | `0.0.0.0` | bind address — every interface, so loopback and the tailnet both work (alias: `ROAN_CONTROL_HOST`); `lan`/`tailscale` resolve to an interface |
| `ROAN_WEB_DIST` | `web/dist` next to the package root | where the built UI lives |
| `ROAN_ALLOW_REMOTE_CONTROL` | unset | `1` lets a non-loopback caller open `/ws` (the tailnet may already, with the credential). The app's own switch wins: with access closed, only loopback gets in |
| `ROAN_PEER_ADVERTISE` | unset | comma-separated hosts to put in the invite instead of the derived ones |
| `ROAN_DISCOVERY` | on | `off` disables the Tailscale scan |
| `ROAN_HOME` | `~/.Roan` | state root |
| `ROAN_SHELL` | unset | `android` changes shutdown behaviour (section 4) |
| `ROAN_APP_EXE` | unset | set by the desktop shell; the executable the login item points at |
| `ROAN_SANDBOX` | unset | `1` wraps every `run_shell` in the detected OS sandbox, or refuses |

The shell never sets the port or the host. `RoanNode.kt` (Android), the Tauri
sidecar (desktop) and the systemd unit (server) pass only what they alone know:
`ROAN_HOME`, `ROAN_LOG_PATH`, `ROAN_SHELL` (and `ROAN_APP_EXE` on desktop).
Port, bind address and the control gate are the daemon's defaults, identical
on every platform — overriding them per platform is how the phone ended up
listening on loopback while its own invite named the tailnet address. Android
additionally passes its tailnet address as `ROAN_PEER_ADVERTISE`, because
Node's interface list cannot see the VPN tunnel.

**Access outside the app** is a switch in Settings → Sync. It is a setting
(`deviceOnly` in `config.json`), so it is synced and holds on every device.
Open (the default), a device and the tailnet may load the UI and open `/ws`
(with the control credential). Closed, only loopback may; `/healthz` and
`/peer` stay reachable so sync keeps working (`src/daemon/device-access.ts`,
the `access` request). The credential is what tells the app's own window from
a browser on the same device: both are loopback, only one holds the token.

**What is synced:** everything in `~/.Roan` except `workspace/` and anything
outside it — settings, keys, connection sign-ins, computer-use permissions
(`computerGrants` in `config.json`), skills, memory, commands. `secrets/` and
`state/` are the local mechanism, not user state. See rule 9 in `AGENTS.md`.

### What one port costs

Every interface is the default bind, so peers can reach `/peer` and the
tailnet can load the UI without configuration; `ROAN_HOST=127.0.0.1` narrows
it to loopback (and then sync has nothing to dial). The gates on that port:

- `/peer` requires the chain token in the upgrade and the chain id in the
  hello;
- `/ws` requires the per-device control credential (`secrets/control-token`,
  presented as a WebSocket subprotocol, bearer header or `?control=`):
  unauthenticated upgrades get `401`, a foreign browser Origin gets `403`
  even with the token, and non-loopback callers are refused unless they are
  on the tailnet or `ROAN_ALLOW_REMOTE_CONTROL=1` (and the access switch is
  open). A tailnet browser is served the page without the token and must be
  given it once;
- `/log` is loopback-or-credential;
- the static UI is public to whoever can reach the port. It is a bundle, not
  data: the chain only moves over `/ws`, which is gated.

When no dialable address exists the invite is `null`: a code without one
fails at the first handshake. `ROAN_PEER_ADVERTISE` is the way to say "I am at
this address anyway" (a proxy, a port forward, or two daemons on one machine).

On the other side, the web UI derives the socket from `window.location` when
the page came over http(s), so the served UI dials `ws://<same host>/ws` by
itself. The native shells (Tauri desktop, Android) load the bundle from their
own origin, dial loopback, and inject the control credential into the webview
(`window.__ROAN__.controlToken`); a loopback page served by the daemon gets it
injected the same way.

## 2. The control protocol

One WebSocket, JSON text per frame, local only — this is not the peer protocol
and a peer never sees these frames. `control.ts` routes, `control-protocol.ts`
types, `docs/api.md` documents every kind.

Client → daemon:

| frame | fields | what happens |
| --- | --- | --- |
| `state` | `t` | reply with `StateResponse` |
| `create_chain` | `t` | `onCreate()`, then the reply + `greet()`; twice is still one chain |
| `join_chain` | `t`, `code` | `onJoin(code)`, then the reply + `greet()` |
| `append` | `t`, `event` | `event.data.text` must be a non-empty string; the daemon picks the session, keeps `event.id` as the echo id, broadcasts, runs a turn |
| `new_session` | `t`, `title?` | starts a conversation, never touches the old one |
| `rename_session` | `t`, `session`, `title` | appends a `session_title` event |
| `rename_node` | `t`, `node`, `name` | appends a fresh `node` announcement |
| `checkpoint` | `t`, `label?` | appends a `checkpoint` event at the head |
| `rewind` | `t`, `seq` | starts a new conversation from that point; nothing is deleted |
| `leave_chain` | `t` | archives identity + chain, then stops into onboarding |
| anything else | `req?` | goes to `onRequest(kind, data, reply)`; the answer is `{ t: "reply", id, data }` with `id` echoing `req` |

`append` is no longer strict about `event.type`: only `event.data.text` is
checked, and the daemon writes the `message` event itself — with
`data.session` resolved here and the client's id reused, so the app's pending
bubble clears on the echo instead of showing the message twice.

The request kinds (`src/daemon/requests.ts` plus `connector-frames.ts`):

`access`, `audit_list`, `auxiliary`, `backup_now`, `backup_settings`,
`backup_status`, `cancel_turn`, `checkpoints_list`, `compact`,
`context_meter`,
`command_remove`, `command_save`, `computer_allow`, `computer_state`,
`computer_stop`, `connection_sign_in`, `connection_token_clear`,
`connection_token_set`, `connections_list`, `cron_list`, `cron_save`,
`generate_config_save`, `generate_config_status`, `generate_key_remove`,
`generate_key_set`, `github_token_remove`, `github_token_set`,
`github_token_status`,
`device_grant`, `doctor`, `edit_branch`, `effort`, `export`, `fallback_model`,
`git_commit`, `git_status`, `goal`, `goal_update`, `health`, `hooks_status`,
`hooks_trust`, `hooks_untrust`, `import_apply`, `import_discover`,
`import_plan`, `job_stop`, `jobs_list`, `mcp_list`, `mcp_save`,
`mcp_server_delete`, `mcp_server_save`, `memory_edit`, `memory_view`,
`mini_stop`, `minis_list`, `model_set`, `models_list`, `models_search`,
`net_probe`, `plan_mode`, `platform_settings` (notifications + autostart),
`plugins_list`, `provider_pick`, `provider_remove`, `provider_save`,
`providers_list`, `queue_remove`, `regenerate`, `role_models`,
`session_archive`, `session_delete`, `session_model_set`, `settings_save`,
`side_question`, `skill_approve`, `skill_delete`, `skill_read`,
`skill_reject`, `skill_save`, `skills_list`, `skills_overview`, `steer`,
`storage_window`, `stt_transcribe`, `sync_test`, `take_deep_link`,
`take_shared`, `theme_set`, `todo_set`, `tool_approval_reset`, `tool_approve`,
`tool_rate_limit`, `tool_rule`, `tools_list`, `tools_state`, `tts_speak`,
`update_check`, `update_download`, `user_answer`, `voice_settings`, `webhook_config_save`, `webhook_config_status`,
`webhook_inbound_secret_remove`, `webhook_inbound_secret_set`,
`webhook_inbound_status`, `webhook_secret_remove`, `webhook_secret_set`, `workspace_list`, `workspace_read`, `workspace_write`. Anything else is
answered `{ error: "unknown request: <kind>" }`. `docs/api.md` documents the
shapes.

Daemon → client, the plain replies and pushes:

```
{ t: "state", data: { onboarding, chain, node, head, peers, nodes, invite,
                      sync?, model, provider, theme, sessions,
                      archivedSessions, activeSession } }
{ t: "chain", chain, node, invite?, head?, targetHead? }
{ t: "control_error", message }
{ t: "reply", id, data }                    // answer to a request kind
{ t: "stream", session, kind, text }        // live assistant/reasoning text
{ t: "queue", session, items }              // messages queued mid-turn
{ t: "ask_user", ... }                      // the agent asks the owner
{ t: "jobs_finished", ... }                 // background jobs ended
{ t: "notify", kind, title, body, session? } // OS notification (turn/job/
                                             // approval/question); local only,
                                             // never a chain event
{ t: "new_session", session? }
```

`peers` is `peerList()` from `peers.ts`: the node ids linked right now, inbound
and outbound. `nodes` is the roster folded from `node` events, each with
`live: true` for this machine, for a connected peer, or for one that spoke
within the presence TTL. `head` is `store.head(chain)`, `0` for an empty chain.
`invite` is a v2 join code carrying every dialable host.

Daemon → client, chain frames go through `encodeFrame` from
`src/protocol/codec.ts`, which validates and version-checks them:

```
{ t: "hello", v: 1, chain, node, haveSeq }
{ t: "events", events: Event[] }
{ t: "append", event: Event }
```

On connect, `greet()` sends `hello` + `state` + one `events` frame with
`store.read(chain, 1, 10_000)` — the first ten thousand events, not the ones the
client says it is missing. With no store it sends only `state`, and
`onboarding` is `true`.

Every event the daemon appends itself is broadcast as `{ t: "append", event }`
through `onAppend`, including `turn_start` and `turn_end` (the turn lock writes
through an adapter that calls `onAppend`). Events a peer appends are broadcast
the same way by the replication watcher, and a `session` / `session_title` event
from anywhere also triggers a fresh `state`.

The socket requires the per-device control credential (section 1): an
unauthenticated upgrade is refused `401` before any frame is read.

## 3. Where state lives

All of it hangs off `RoanPaths` in `paths.ts`, rooted at
`process.env["ROAN_HOME"] ?? join(homedir(), ".Roan")`.

| `RoanPaths` field | path | written by |
| --- | --- | --- |
| `home` | `~/.Roan` | `ensurePaths`, `migrateLegacyHome` |
| `secrets` | `~/.Roan/secrets` | `ensurePaths` |
| `workspace` | `~/.Roan/workspace` | `ensurePaths`; the local workspace |
| `syncedWorkspace` | `~/.Roan/synced-workspace` | `ensurePaths`; the turn's `cwd` |
| `state` | `~/.Roan/state` | `ensurePaths`, `migrateStateSplit` |
| `database` | `~/.Roan/state/chain.db` | `EventStore` — one SQLite file, every chain |
| `configFile` | `~/.Roan/config.json` | `loadSettings` reads provider/model/key, `effort`, `access.fullDisk`, `fallbackModel`/`fallbackProvider`, `auxiliary`, `roleModels`, `deviceOnly`, `theme`, `computerGrants`, `notifications`, `autostart`, `voice`, `toolRateLimit`; `saveSettings` writes it |
| `identityFile` | `~/.Roan/secrets/identity.json` | `saveIdentity`, mode `0600` |

Other files in the home, written by the handler that needs them:
`cron.json`, `hooks.json`, `policy.json`, `webhooks.json`, `generate.json`,
`github.json`, `web.json` (all part of the env), `providers.json`, `plugins/<id>/plugin.json`,
`exports/` (`export`), `updates/` (`update_download`),
`secrets/control-token`, `state/hooks-trust.json`,
`workspace/logs/audit.jsonl`, and the Android one-slot inboxes next to the
home (`take_shared`, `take_deep_link`).

`loadSettings` returns `DEFAULTS` when the file is missing or not JSON, and
falls back per field when a value is not a string. `loadIdentity` returns
`null` when the file is missing, and throws `identity file is missing <key>`
when a required field is absent. `identity.json` holds `nodeId`, `chainId`,
`token`, `createdAt`.

`history.ts` stores nothing: `historyFromEvents` maps a slice of the chain into
`ChatMessage[]` — `message` to `user`, `assistant` to `assistant`,
`tool_result` to `tool` with `tool_call_id: replay-<id>`. `tool_call` is not
replayed. `runTurn` prefers `sessionMessages(events, session)` when a session
is known, so a turn only sees its own conversation.

The daemon writes to stderr and keeps a bounded ring in memory for `/log`; there is no rotated log file (the uncalled logger was deleted round 3). The audit log is the one persisted log (above).

## 4. One turn end to end

1. The app sends `{ t: "append", event: { id, data: { text, session?, image?, images?, attachments? } } }`.
2. `control.ts` validates the text, lifts `data.session`, `event.id` (echo id),
   the photos (`image` for one, `images` for several, each mime + base64
   under 1.6 M) and any text attachments (`attachments`: name + inline
   content, capped in `src/chain/attachments.ts`), then calls
   `onMessage(text, session, echoId, images, attachments)`. The message
   event stores the attachments whole, so they sync with the chain and
   history replay (`sessionMessages`, `historyFromEvents`) re-joins them
   to the words for every later turn; the transcript shows only the names.
3. `main.ts` `runMessage` resolves the conversation (`resolveSession`, else a
   new one titled after the first words), appends the `message` event with the
   client's id, broadcasts it, and auto-titles a conversation on its first
   message (`autoTitleFor` → `session_title`).
4. It folds goals (`foldGoals` → `goalContext`) into the front of the system
   prompt, runs `turn_start` hooks from `hooks.json`, and creates an
   `AbortController` plus a steer inbox before calling `runTurn` (not awaited).
5. `runTurn` calls `acquire()`, which reads the last `1_000` events, derives the
   open turn, and compare-appends `turn_start` with `data: { ttlMs }` at the
   next free seq. If another node holds the turn it appends an `error` event —
   `<owner> is already working on this chain` — and returns without calling the
   model.
6. It builds history (`sessionMessages`), applies a manual compaction when
   the chain holds one (the `compaction` event's summary replaces the
   messages it covers), condenses past a window into a digest attached to
   the prompt, and gates the tool list:
   in plan mode only `planModeTools` are offered, the rest are answered with a
   refusal sentence (`planModeForbidden` / `planModeRefusal`).
7. `new Agent({ provider, fallback, tools, systemPrompt, cwd, history, effort,
   signal, onBeforeRequest })` drives `model → tool → model`, retrying busy
   providers (`Retry-After` honoured) and aborting a silent one. Its events
   become chain events: `tool_start` → `tool_call`, `tool_end` → `tool_result`,
   `error` → `error`, accumulated `reasoning` → `reasoning`. Assistant text is
   accumulated into one `assistant` event, and streamed live to windows as
   `stream` frames meanwhile. Past 20 tools, schemas are deferred behind
   `tool_search`.
8. A steer arriving mid-turn is only injected after a round's tool results and
   before the next request (`onBeforeRequest`), never on top of the live
   question. It is recorded as a `message` event flagged `steer`, so it stays in
   the conversation where it was typed.
9. When the loop returns, the accumulated text is appended once as `assistant`
   `{ text }` if it is not blank; an empty return appends an `error` saying so.
10. `finally` calls `release()`, which appends `turn_end` — through the same
    adapter, so the turn's `usage` (tokens and cost, when the provider reported
    them) rides on that event and the app can print a line under the answer.
11. Back in `runMessage`: `activeTurn`/`activeSteer` are cleared, a `notify`
    frame goes to connected windows (desktop notification; the synced
    `notifications` setting gates it) and the line `notify:turn-done` goes to
    stderr (the Android service tails it), the `turn_end` hooks run — only if
    this device trusted the exact `hooks.json` — and `distilMemories` writes
    at most three durable facts as `memory` events plus a folded `MEMORY.md`.
    A failed distil is logged and never breaks the turn. Stopping a turn
    (`cancel_turn`) aborts the loop and any waiting question/approval.

Shutdown: `SIGINT`/`SIGTERM` stop discovery and the peer links and exit.
`stopDaemon("left the chain")` closes the control server and peers; on
`ROAN_SHELL=android` it returns without `process.exit`, because exiting from the
node thread there aborts the whole app.

## 5. Peers, discovery and the background loops

`startReplication()` (once per process) builds a `ChainNodeStore` over the
store, watches applied events (presence, broadcast to the app windows, workspace
and blob application, `serveDelegation` for `run_on_node`), then
`startPeers({ store, token, host: bindListenHost(bind), port: PEER_PORT })` —
`startPeerServer` mounted on `control.mountUpgrade("/peer", …)` — the same
HTTP server, so there is no peer port — replication handshake included, plus an outbound
`PeerClient` per joined peer with backoff.

With `ROAN_DISCOVERY` not `off`, `startDiscovery` asks Tailscale for the
network every 20 s, probes the peer port on every address, and calls `addPeer`
for whatever answers. The invitation is not a security boundary: the handshake
refuses a wrong token or a different chain.

Three timers keep this device's copy equal to the chain:
`startEnvLoop` (10 s, adopts a peer's env snapshot and publishes this one, then
announces the node), `startWorkspaceLoop` (5 s, scan → `workspace` and `blob`
events for changed files, applies events that arrive), and `startCron` (30 s,
`dueJobs` from `cron.json`, each job runs as a turn in a conversation named
after it; a firing is claimed with a `cron_job` chain event before the turn runs,
so two awake devices fold the same last-run view and do not both fire). The
schedule language (`src/cron/schedule.ts`) is `every 30m`, `daily 07:30`,
`weekdays 07:30`, `weekends 09:00`, `weekly mon 07:30`, `once 2026-12-20 07:30`
and `in 2h`. Wall-clock forms are local to the device that fires them — the
chain carries the spec, not a timezone — and are built from local calendar
fields, so DST days still fire at the wall-clock time asked for. `in …` is
anchored to an absolute `once …` at save time (or on the first tick over a
hand-edited file), and a one-shot disables itself in `cron.json` after
firing; the claim event keeps a device with a stale copy of the file from
firing it again.

## 6. Not built yet

- There is no handler for the `peers` request type (`control-protocol.ts`
  declares it); the live list rides on `state` instead. A `{ t: "peers" }` frame
  is answered `unknown request: peers`.
- The client's `hello` / `haveSeq` does not drive catch-up; the greeting is
  always the first `10_000` events. (A tokenless app hello is answered with
  `hello` + `state`; a peer hello on `/ws` is refused — peers use `/peer`.)
- `/log` serves the last 64 KB of stderr, kept in memory; no log file.
- Inbound webhooks: `handleIncoming` exists, no HTTP route calls it. Outbound
  (`send_webhook`) and the GitHub connector tools are live.
- Start-at-login is `login-item.ts`. The desktop daemon still stops when the window closes —
  there is no supervisor keeping it alive (Android has the foreground service).
- `tool_req` / `tool_res` are served for `run_on_node`, but there is no second
  forwarding hop, and ordinary tool calls are not yet addressed per call
  (AGENTS.md rule 5's open half).
- Conflict semantics for two nodes appending at the same `seq` while
  partitioned are undecided; the integration test for it is skipped
  (`docs/manager/truth.md` §1.7).
