# Ownership map

One path, one owner. Three seams, three leads (after the five manager gates).
If two streams need the same file, the file belongs to one seam and the other
asks that owner; it is never edited by both.

- Generated from `docs/manager/ownership.json` by `node scripts/ownership.mjs --write`;
  the map, the contracts and the definitions of done all come from that file.
- Checked by `node scripts/ownership.mjs --check`; it must pass on `main`.
- Counted scope: every tracked file under `src/`, `web/src/` and `src-tauri/`.
  `web/` outside `web/src/` is App-owned by the map but outside that count.

| Seam | Owner | Charter | Files |
|---|---|---|---|
| Core | `lead-core` | The chain and the machines: events, order, sync, peers, identity, the daemon that hosts them, env that travels, workspace replication, schedules. | 213 |
| Tools | `lead-tools` | The agent: the loop, providers and model calls, the tool surface, safety and approvals, hooks, MCP, plugins, browser/computer, generation, research, connectors. | 268 |
| App | `lead-app` | Every surface: the web UI, the desktop and Android shells, installers and updates, deep links, mobile integration, the packaging pipeline. | 239 |

## Contracts

- **Core → Tools**: the event chain (append, read, order), the control frames, identity, env snapshots, peer/transport links. Tools never writes the chain outside the append API and never opens its own socket.
- **Tools → Core**: the agent event stream and tool results; a turn's appends go through the turn store, so one writer per turn stays true.
- **Core → App**: the pushed frames in `src/daemon/control.ts` (`state`, `append`, `stream`, `queue`, `ask_user`, `jobs_finished`) and the daemon state/replies in `src/daemon/control-protocol.ts`; files and backups under `~/.Roan`.
- **App → Core**: control requests: `append` (a message), `cancel_turn` (stop), `tool_approve`, `user_answer`, `plan_mode`, `session_*`, `settings_*`, `sync_*`. `select_session` is client-local, not a frame.
- **Tools → App**: the text of tool cards, diffs, charts and approvals; the app renders what the daemon pushed, it never re-derives the chain.
- **App → Tools**: nothing directly; UI actions are control frames that the daemon turns into tool/agent behaviour.

Shared contracts (owned by one seam, the other asks before changing the shape):

- `src/daemon/control.ts` — core: the push union the app parses; mirrored in `web/src/chain.ts` (App) — changing a frame shape is a two-seam ask
- `src/daemon/control-protocol.ts` — core: daemon state and chain replies; mirrored in `web/src/chain.ts`
- `src/types.ts` — tools: the agent/tool contract Core and App import
- `src/chain/store.ts` — core: event append/read; the only write path into the chain

## Definition of done, per seam

- **core**: the integration suite green (`tests/integration/*`), chain/order and chaos tests green, a device proof for anything that changes sync or the Android service, and `docs/chain.md`/`docs/protocol.md` updated in the same merge.
- **tools**: typecheck, unit and turn-level tests green (a real runner turn with the stub model for every tool route), `tests/integration/two-daemons.test.ts` when a tool is addressed, docs/providers/tools docs updated.
- **app**: typecheck, web tests and web build green, an emulator screenshot for layout/shell changes, the published-APK check when the shell changes, and `docs/app/*` updated.
- **all**: main stays green, the reviewed-merge gate is obeyed, no unproven row is marked PROVEN in `docs/manager/truth.md`.

## Path rules

### Core — 10 path rules

- `src/chain/`
- `src/sync/`
- `src/transport/`
- `src/protocol/`
- `src/env/`
- `src/workspace/`
- `src/cron/`
- `src/testing/`
- `src/version.ts`
- `src/daemon/`

### Tools — 53 path rules

- `src/agent.ts`
- `src/agent.test.ts`
- `src/agent-chaos.test.ts`
- `src/chaos-fuzz.test.ts`
- `src/tools.ts`
- `src/tools/`
- `src/safety/`
- `src/turn/`
- `src/providers/`
- `src/provider.ts`
- `src/context/`
- `src/types.ts`
- `src/usage.ts`
- `src/usage.test.ts`
- `src/memory/`
- `src/skills/`
- `src/knowledge/`
- `src/hooks/`
- `src/mcp/`
- `src/plugins/`
- `src/browser/`
- `src/computer/`
- `src/generate/`
- `src/research/`
- `src/charts/`
- `src/webhooks/`
- `src/connectors/`
- `src/import/`
- `src/codeintel/`
- `src/voice/`
- `src/stt/`
- `src/side/`
- `src/web/`
- `src/daemon/auxiliary.ts`
- `src/daemon/auxiliary.test.ts`
- `src/daemon/integration-tools.ts`
- `src/daemon/integration-tools.test.ts`
- `src/daemon/mcp-runtime.ts`
- `src/daemon/mini.ts`
- `src/daemon/mini.test.ts`
- `src/daemon/mini-registry.ts`
- `src/daemon/mini-registry.test.ts`
- `src/daemon/plan-tools.ts`
- `src/daemon/providers.ts`
- `src/daemon/providers-presets.test.ts`
- `src/daemon/relay.ts`
- `src/daemon/turn-runner.ts`
- `src/daemon/turn-runner.test.ts`
- `src/daemon/turn-gates.test.ts`
- `src/daemon/turn-recovery.test.ts`
- `src/daemon/thought.ts`
- `src/daemon/thought.test.ts`
- `src/daemon/history.ts`

### App — 8 path rules

- `web/`
- `src-tauri/`
- `src/mobile/`
- `src/packaging/`
- `src/deeplink.ts`
- `src/deeplink.test.ts`
- `src/keybindings.ts`
- `src/keybindings.test.ts`

Outside the three seams (manager-owned until assigned): `docs/`, `scripts/`, `.github/`, `.githooks/`, `tests/`, `cli/`, `sdk/`, `AGENTS.md`, `PLAN.md`, `README.md`, `TODO.md`, `package.json`, `package-lock.json`, `tsconfig.json`.

