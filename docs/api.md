# Control API

The daemon's local control port, frame by frame. This is the protocol the
desktop window, the Android shell and `sdk/client.ts` speak; it is not the peer
protocol (`docs/protocol.md`) and nothing here crosses the network to another
node.

Every shape below was read from the code, not designed here:

- `src/daemon/control.ts` — the socket, the frames it routes, the greeting.
- `src/daemon/control-protocol.ts` — the typed control frames (`state`,
  `create_chain`, `join_chain`, `peers`) and the join code.
- `src/daemon/requests.ts` — the `onRequest` handler: every other request kind
  and its reply; `src/daemon/state.ts` builds `state()`.
- `sdk/client.ts` — the client half of the subset an embedder needs.

Where the code has no answer, this document says so instead of inventing one.

## 1. Where it listens

| Fact | Value | Source |
| --- | --- | --- |
| URL | `ws://127.0.0.1:6769/ws` (`/` still works; both speak the same frames) | `control.ts`, `web/src/chain.ts` |
| Port | `ROAN_PORT`, default `6769` (alias `ROAN_CONTROL_PORT`) | `main.ts`, `context.ts` |
| Host | `ROAN_HOST`, default `0.0.0.0` (alias `ROAN_CONTROL_HOST`); the UI dials loopback/tailnet on it | `context.ts` |
| Other paths | `/` static UI, `/peer` peer sync, `/log` daemon log, `/healthz`, `POST /instance/link` single-instance deep-link forwarding (loopback + credential; broadcasts a `deep_link` frame), `POST /pair` one-time pairing-code redemption (origin-checked, rate-limited) | `control-http.ts`, `control.ts` |
| Transport | plain WebSocket text frames, JSON only | `control.ts` |
| Auth | per-device credential in `secrets/control-token`, presented as WebSocket subprotocol `["roan-control", token]` (or bearer header, or `?control=`); unauthenticated upgrades get 401, foreign browser origins 403; non-loopback callers are also refused unless tailnet or `ROAN_ALLOW_REMOTE_CONTROL=1` | `control.ts`, `control-credential.ts` |
| TLS | none | — |

One socket carries two protocols, and the server does not distinguish them by
path or by a handshake:

- **control frames** — plain `JSON.stringify` of the objects in this document.
- **chain frames** — `hello`, `events`, `append`, encoded by
  `src/protocol/codec.ts` (`encodeFrame`), which validates them against protocol
  version `1` and drops unknown fields.

A frame that is not a JSON object is dropped silently (`control.ts` returns on a
parse failure); nothing is sent back to say so.

## 2. Connect greeting

`greet()` runs on every new connection (`control.ts`).

With a chain:

```
{ t: "hello", v: 1, chain, node, haveSeq }     // encodeFrame, v is the literal 1
{ t: "state", data: DaemonState }
{ t: "events", events: Event[] }               // only if the store has events
```

`haveSeq` is `state.head`. The backlog is `store.read(chain, 1, 10_000)` — the
first ten thousand events, not the ones the client is missing — and the frame is
omitted when the chain is empty.

Without a chain (onboarding):

```
{ t: "state", data: DaemonState }              // onboarding: true
```

There is no per-client id and no subscription: every connected socket receives
every broadcast and every `sendState()`.

## 3. Daemon → client control frames

| `t` | Shape | When |
| --- | --- | --- |
| `state` | `{ t, data: DaemonState }` | Greeting, an answered `state` request, and pushes after create/join, a provider pick, a node or session rename, an archive or a delete (§4.4) |
| `chain` | `{ t, chain, node, invite?, head?, targetHead? }` | Answer to `create_chain` / `join_chain`; `invite` after create (or a repeated create), `head`/`targetHead` after join |
| `control_error` | `{ t, message }` | `create_chain` / `join_chain` / `node_remove` refused |
| `reply` | `{ t, id, data }` | Answer to a request/reply kind; `id` echoes the request's `req` |
| `stream` | `{ t, session, kind: "assistant" \| "reasoning", text }` | Live text/reasoning fragments during a turn |
| `queue` | `{ t, session, items }` | Messages queued while a turn runs |
| `ask_user` | question fields | The agent asks the owner; answered with the `user_answer` request |
| `jobs_finished` | job fields | Background jobs ended |
| `notify` | `{ t, kind, title, body, session? }` | OS notification for turn/job/approval/question; local only, never chained |
| `new_session` | `{ t, session? }` | The conversation `new_session` just opened |

`DaemonState`, from `state()` in `state.ts` (typed in `control-protocol.ts`):

| Field | Type | Meaning |
| --- | --- | --- |
| `onboarding` | `boolean` | True when there is no chain on this machine |
| `chain` | `string \| null` | Chain id |
| `node` | `string \| null` | This machine's node id |
| `head` | `number` | `store.head(chain)`; `0` with no chain |
| `peers` | `string[]` | Node ids connected right now |
| `nodes` | `{ node, name, host, port, live? }[]` | Every node that ever announced itself, newest fact per node |
| `invite` | `string \| null` | The `v2` join code another device pastes in; `null` before a chain |
| `model` | `string?` | Current model |
| `provider` | `string?` | Current provider id |
| `sync` | `{ targetHead, upToDate, test?, grants?, peers? }?` | Join progress, sync self-test, device grants, per-link peer detail |
| `theme` | `"dark" \| "light" \| "system"?` | The synced appearance setting |
| `fontSize` | `"small" \| "normal" \| "large" \| "xlarge"?` | The synced text-size setting |
| `accent` | `"green" \| "blue" \| "purple" \| "orange" \| "rose"?` | The synced accent-colour setting |
| `sessions` | `{ id, title, messages, ephemeral?, branchOf? }[]?` | Conversations in the order they started; deleted and finished ephemeral ones are left out; `branchOf` marks an edit/rewind branch |
| `archivedSessions` | `{ id, title, messages }[]?` | Archived conversations, hidden from the drawer |
| `activeSession` | `string \| null?` | The conversation a bare `append` lands in |

`nodes[].live` is true for the local node while its daemon runs, and for a peer
that is connected or spoke recently.

## 4. Client → daemon frames

### 4.1 `state`

```
→ { t: "state" }
← { t: "state", data: DaemonState }
```

### 4.2 `create_chain` and `join_chain`

```
→ { t: "create_chain" }
→ { t: "join_chain", code }          // code: the pasted/scanned invite, opaque
← { t: "chain", chain, node, invite? }
← { t: "control_error", message }    // on a throw
```

- `create_chain` is idempotent: with a chain already present it answers the
  existing `chain`, `node` and `invite` and writes nothing (`onCreate` in
  `main.ts`).
- `join_chain` decodes the code (`decodeJoinCode`), writes a new identity,
  starts replication, dials every host in the code, and answers
  `{ t: "chain", chain, node, head, targetHead? }` with **no** `invite`.
  Repeating the same join is idempotent: the same node id answers again.
- A bad code makes the promise reject, which surfaces as `control_error` with
  the decoder's message (`this is not a Roan invite code`, `invite code has no
  usable port`, …).
- Joining a *different* chain while already on one is refused with
  `control_error`: leave first (`leave_chain` archives the old identity and
  database), then join. Nothing is silently overwritten.
- After either answer, the server also runs `greet()` on that socket, so a
  `hello` / `state` / backlog follows.

### 4.3 `append`

```
→ { t: "append", event: { id?, data: { text, session?, image?, images?, attachments? } } }
```

No reply is sent. `control.ts` reads only `event.data` and `event.id`; every
other field is ignored — the daemon writes chain, seq, node and ts itself.

| Field | Rule |
| --- | --- |
| `data.text` | Required. A blank or missing text is dropped **silently**, no error frame |
| `data.session` | Optional; which conversation the message belongs to |
| `data.image` | Optional `{ mime, data }` — one photo, the original field; both strings and `data` between 1 and 1,599,999 characters, else ignored while `text` still lands |
| `data.images` | Optional list of `{ mime, data }` for several photos (at most 4); read instead of `image` when present and non-empty. One photo is stored back as `image`, several as `images` |
| `data.attachments` | Optional list of `{ name, content }` text files, inline and whole: at most 8 files, 64,000 characters each, 192,000 together; excess and malformed entries are dropped, the words still land. Stored on the message event, so they sync and replay into later turns |
| `event.id` | Optional non-empty string; travels as the echo id so a UI can drop its pending bubble |

The daemon then appends the `message` event and broadcasts
`{ t: "append", event }` to every client.

### 4.4 Frames with no reply

These reach a dedicated handler and nothing is sent back:

| `t` | Fields | Effect |
| --- | --- | --- |
| `new_session` | `title?`, `ephemeral?` | Starts a conversation; answers `{ t: "new_session", session }` |
| `node_remove` | `node` | Appends a `node_remove` tombstone; refusal answers `control_error` |
| `rename_session` | `session`, `title` | Appends `session_title`; ignored unless both are non-blank |
| `rename_node` | `node`, `name` | Appends a `node` event for a known node |
| `checkpoint` | `label?` | Appends `checkpoint` with `label ?? "checkpoint"` |
| `rewind` | `seq` | Opens a new conversation from that seq; nothing is deleted |
| `leave_chain` | — | Archives the identity and stops the daemon; this socket drops |

Where a mutation changes what a window shows, the daemon calls `sendState()`
afterwards, so a `state` frame may arrive without anyone asking.

### 4.5 One-shot requests

Everything else is a request/reply kind handled by `onRequest` in
`requests.ts` (87 kinds):

```
→ { t: "<kind>", req: "<correlation id>", …request data }
← { t: "reply", id: "<same id>", data: <any JSON> }
```

- `req` is the correlation id. `id` **inside the frame body is request data**
  (a provider account id, for example) and is never used as the reply address.
- One kind reuses that field as data: `tool_approve` reads `req` as the pending
  approval it answers, and the reply still echoes it as `id`. A client that
  wants to answer an approval must use the approval id as the correlation id —
  `sdk/client.ts` takes it as the third argument of `request()`.
- Without a `req` string, no reply is sent at all — not even an error.
- An unknown kind is answered as data:
  `{ t: "reply", id, data: { error: "unknown request: <kind>" } }`.
- Replies go only to the socket that asked; they are never broadcast.
- A handler that throws is caught and answered with `{ error: "<message>" }`.
- Whether a refusal uses `{ ok: false, error }` or bare `{ error }` varies by
  kind; the tables below show what each one actually writes.

## 5. Request kinds

`—` means the request carries no fields beyond `t` and `req`.

### Workspace (the synced workspace on this machine)

| Kind | Request data | Reply data |
| --- | --- | --- |
| `workspace_list` | `root?` (`"workspace"` or synced, default synced) | `{ root, files: { path, bytes, kind, hash }[] }`, sorted by path |
| `workspace_read` | `path` | `{ path, content, mime }` or `{ error }` |
| `workspace_write` | `path`, `content` | `{ ok: true, hash }` or `{ error }`; also appends a `workspace` event |

### Cron

| Kind | Request data | Reply data |
| --- | --- | --- |
| `cron_list` | — | `{ jobs }` — the parsed `cron.json`, shape owned by `src/cron` |
| `cron_save` | `jobs: CronJob[]` | `{ ok: true, jobs }` (the stored list; an `in …` schedule is anchored to `once …`), or `{ ok: false, error }` when a job would be silently dropped (missing title/prompt, unreadable schedule) |

### Turns and conversations

| Kind | Request data | Reply data |
| --- | --- | --- |
| `regenerate` | `seq` | `{ ok: true }` or `{ error }`; marks a checkpoint and re-asks the question before that seq |
| `cancel_turn` | — | `{ ok: true }`, or `{ ok: false, error: "no turn is running" }` |
| `steer` | `text` | `{ ok: true, replaced, previous }` (see `src/turn/steer.ts`), or `{ ok: false, error: "no turn is running" }` |
| `checkpoints_list` | — | `{ checkpoints: { seq, label, ts, session? }[] }`, newest first |
| `session_archive` | `id`, `archived?` | `{ ok: true }` or `{ ok: false, error }`; appends a `session` event |
| `session_delete` | `id` | `{ ok: true }`; appends a `session` event with `deleted: true` |
| `compact` | `session?`, `action: "preview" \| "apply"`, `previewId?` | preview: `{ ok, previewId, summary, summarised, kept, tokensBefore, tokensAfter }` (estimates, nothing stored); apply: `{ ok, covers, tokensBefore, tokensAfter }`, appends a `compaction` event |
| `context_meter` | `session?` | `{ ok, session, model, provider, usedTokens, windowTokens, percent, estimated }`; window/percent null when the model is uncatalogued |

### Providers, models and settings

| Kind | Request data | Reply data |
| --- | --- | --- |
| `providers_list` | — | `{ presets, source, active, accounts: { id, label, baseUrl, keySet, preset }[] }` |
| `provider_save` | `label`, `baseUrl`, `apiKey?`, `preset?`, `id?` | `{ ok: true, id, keySet }` or `{ error }` |
| `provider_remove` | `id` | `{ ok: true }` |
| `provider_pick` | `id`, `model?` | `{ ok: true, provider, model }` or `{ error: "unknown provider" }` |
| `models_list` | `id` | `{ models, error? }` or `{ error: "unknown provider" }` |
| `model_prefs` | `provider?`, `model?`, `favorite?` | `{ ok, favorites, recents }` — the synced starred/recent models; with all three fields it stars or unstars one |
| `models_search` | `query?` | `{ models: { provider, providerName, model, modelName, context? }[], total, source }` (at most 200) |
| `settings_save` | any of `apiKey`, `baseUrl`, `model`, `provider` | `{ ok: true, model, provider, keySet }` or `{ error: "nothing to save" }`; the key is never echoed |
| `model_set` | `provider`, `model` | `{ ok: true, model, baseUrl }` or `{ error }` |
| `effort` | `effort?: "low" \| "normal" \| "high"` | `{ ok: true, effort }` or `{ ok: false, error }`; appends nothing. Without `effort` it only reports the level that is set |

### MCP servers and tools

| Kind | Request data | Reply data |
| --- | --- | --- |
| `mcp_save` | `text` (whole file) | `{ ok: true }` or `{ error }` — validated before it is written |
| `mcp_server_save` | `id`, `label?`, `transport?: "stdio" \| "http"`, `url?`, `command?`, `enabled?` | `{ ok: true, id }` or `{ ok: false, error }`; appends an `mcp_server` event |
| `mcp_server_delete` | `id` | `{ ok: true, id }` or `{ ok: false, error }`; appends a removal event |
| `tools_list` | — | `{ tools: { name, description }[] }` |
| `tools_state` | — | `{ ok: true, tools: { name, source, enabled, ask, approved }[], servers }` |
| `tool_rule` | `tool`, `enabled?`, `ask?` | `{ ok: true, tool }` or `{ ok: false, error }`; appends a `tool_rule` event |
| `tool_approve` | `req`, `allow?` | `{ ok: true, tool, learned }` or `{ ok: false, error: "no pending approval for that req" }` |
| `tool_approval_reset` | `tool` | `{ ok: true, tool }` or `{ ok: false, error }` |
| `skills_list` | — | `{ skills: { name, description, files }[], root }` |

### Export, import and device

| Kind | Request data | Reply data |
| --- | --- | --- |
| `export` | `what`: `"chain"` or a session id | `{ ok: true, path, shared, count }` or `{ ok: false, error: "unknown conversation" \| "no chain to export yet" }` |
| `take_shared` | — | `{ ok: true, text }` — the Android share inbox, one read clears it |
| `storage_window` | — | `{ ok, created, existed, refused }` (see `src/daemon/storage-window.ts`) |
| `import_discover` | `candidates: string[]` | `{ ok: true, files: { path, kind, bytes }[] }` or `{ ok: false, error: "no chain" }` |
| `import_plan` | `candidates: string[]` | `{ ok: true, plan: { adds, conflicts } }` or `{ ok: false, error: "no chain" }` |

| `import_apply` | `candidates: string[]` | applies the plan into `imported/` (env), or `{ ok: false, error }` |

### Plan mode and goals

| Kind | Request data | Reply data |
| --- | --- | --- |
| `plan_mode` | `session?`, `enabled?`, `approve?` | `{ ok: true, session, enabled }` or `{ ok: false, error }`; appends a `plan_mode` event (`approve: true` records an approval) |
| `goal` | `text` | `{ ok: true }` or `{ ok: false, error: "no chain or empty goal text" }`; appends a `goal` event |
| `goal_update` | `id`, `status: "open" \| "done" \| "cancelled"`, `note?` | `{ ok: true }` or `{ ok: false, error }`; appends a `goal_update` event |
| `command_save` | `name`, `prompt` | `{ ok: true, name }` or `{ ok: false, error }`; appends a `command` event. `$args` in the prompt is where the typed text goes |
| `command_remove` | `name` | `{ ok: true, name }` or `{ ok: false, error }`; appends a `command` tombstone |

A message that starts with `/name` and names a saved command is expanded by the
daemon before the turn: the `message` event carries the prompt as `text` and
the line as typed as `typed`. Any other slash line is sent unchanged.

### The rest of the kinds

Grouped by screen; reply shapes follow the same `{ ok, ... }` / `{ error }`
convention as above and are read from `requests.ts` where a client needs them.

| Area | Kinds |
| --- | --- |
| Turns | `side_question`, `queue_remove`, `user_answer`, `edit_branch`, `session_model_set` |
| Safety | `audit_list`, `tool_rate_limit`, `hooks_status`, `hooks_trust`, `hooks_untrust`, `access` |
| Models | `fallback_model`, `role_models`, `auxiliary` |
| Connections | `connections_list`, `connection_sign_in`, `connection_token_set`, `connection_token_clear`, `github_token_status`, `github_token_set`, `github_token_remove` (the built-in GitHub tools token; status is `signedIn` boolean only) |
| Integrations | `webhook_config_status`, `webhook_config_save`, `webhook_secret_set`, `webhook_secret_remove` (outbound), `webhook_inbound_status`, `webhook_inbound_secret_set`, `webhook_inbound_secret_remove` (inbound), `generate_config_status`, `generate_config_save`, `generate_key_set`, `generate_key_remove` (secrets are set/remove/status only, never echoed) |
| Skills/memory | `skills_overview`, `skill_read`, `skill_save`, `skill_delete`, `memory_view`, `memory_edit` |
| Jobs/minis | `jobs_list`, `job_stop`, `minis_list`, `mini_stop` |
| Computer | `computer_state`, `computer_allow`, `computer_stop`, `device_grant` |
| Git | `git_status` (files plus staged/unstaged diff, `diffError` when the diff fails), `git_commit` |
| Platform | `platform_settings` (notifications, autostart, notificationPrefs: per-kind switches + quietStart/quietEnd), `appearance_set` (theme, fontSize, accent; `theme_set` is the older name), `voice_settings`, `tts_speak`, `stt_transcribe`, `take_deep_link` |
| Updates/doctor | `update_check`, `update_download`, `doctor`, `health`, `net_probe`, `sync_test` |
| Misc | `plugins_list`, `todo_set`, `setup_guide` (first-run checklist dismissal, synced; `state` also carries `modelConfigured` and `setupGuideDismissed`) |

## 6. What the code does not do

Named so a client does not wait for them:

- **`peers` is typed but not handled.** `PeersRequest` exists in
  `control-protocol.ts`, but `control.ts` has no branch for it, so it falls into
  the generic request path and is answered
  `{ error: "unknown request: peers" }` — and only if the frame carries `req`.
  Peer ids come from `state.peers` instead.
- **A client `hello` does not drive catch-up.** A tokenless app hello is
  answered with `hello` + `state`; the backlog is always the greeting's first
  10,000 events, whatever `haveSeq` the client claims. A peer hello (with a
  token) on `/ws` is refused — peers belong on `/peer`.
- **No TLS, no per-client identity beyond the device credential.** The
  control token proves "this device's app", not which window; a same-user
  process can read the file, so it is not a boundary against the owner's
  own account (see `docs/security.md`).
- **No acknowledgement of `append`.** Nothing comes back except the broadcast
  echo of the stored event.
- **`rename_session`, `leave_chain`, `rename_node`, `checkpoint` and `rewind`
  never reply**, not even on failure (a blank title, an unknown node id or an
  unknown seq is dropped where it stands). `new_session` and a refused
  `node_remove` do answer (above).
- **No `state` after `append`.** A message changes `head`; the daemon does not
  push a fresh `state` for it. Ask for `state` if you need the new head.
- **The frames are not independently versioned.** Control frames carry no `v`;
  only the chain frames do (literal `1`).
- **The greeting backlog is capped.** A chain past 10,000 events greets with
  the first 10,000; later events arrive as live `append` frames.

## 7. The SDK

`sdk/client.ts` is a dependency-free typed client over this port (the runtime's
global `WebSocket`; Node 22 has one). It is not part of `tsconfig`'s `src` tree;
`sdk/tsconfig.json` type-checks it and `tests/sdk-client.test.ts` runs it against
a fake server.

```ts
import { connect, ControlClientError } from "./sdk/client.js";

const client = connect("ws://127.0.0.1:6769/ws", { controlToken });
const state = await client.state();              // DaemonState
await client.send("hello", state.activeSession ?? undefined);
await client.append({ id: "mine", data: { text: "with image", image: { mime: "image/png", data } } });
const result = await client.export("chain");     // { ok, path, shared, count } | { ok: false, error }
const plan = await client.request("plan_mode", { enabled: true });
client.close();
```

| Member | Behaviour |
| --- | --- |
| `connect(url, options?)` | Returns at once; the first call waits for the handshake. `options`: `controlToken` (the device credential from `secrets/control-token`; without it the daemon refuses the upgrade), `timeoutMs` (default 15 000), `socket(url)`, `newId()` |
| `state()` | Sends `{ t: "state" }`, resolves with `DaemonState` |
| `append(event)` | Writes `{ t: "append", event }`; resolves with the event id once written, not when the daemon stored it |
| `send(text, session?)` | `append` with `{ text, session? }` |
| `export(what)` | `export` request; a refusal is returned as `{ ok: false, error }`, not thrown |
| `request(kind, data?)` | Any other request kind from §5; `data` is returned untouched |
| `request(kind, data, correlation)` | Same, with the reply address chosen by the caller — needed for `tool_approve`, whose request data (`req`) is the correlation id |
| `close()` | Closes the socket; anything in flight rejects with `closed` |

Every failure is a `ControlClientError` with a `code`:
`connect_failed` (the port did not answer), `timeout` (no reply in time),
`closed` (the socket went away), `bad_reply` (a `control_error`, a non-JSON
frame, or a request the client refuses to send). There is no reconnect loop and
no outbox: a caller that wants either builds it on top.
