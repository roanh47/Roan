# Ownership map

One path, one owner. Three seams, three leads (after the five manager gates).
If two streams need the same file, the file belongs to one seam and the other
asks that owner; it is never edited by both.

- Generated from `docs/manager/ownership.json` by `node scripts/ownership.mjs --write`.
- Checked by `node scripts/ownership.mjs --check`; it must pass on `main`.
- Scope: every tracked file under `src/`, `web/src/` and `src-tauri/`.

| Seam | Owner | Charter | Files |
|---|---|---|---|
| Core | `lead-core` | The chain and the machines: events, order, sync, peers, identity, the daemon that hosts them, env that travels, workspace replication, schedules. | 189 |
| Tools | `lead-tools` | The agent: the loop, providers and model calls, the tool surface, safety and approvals, hooks, MCP, plugins, browser/computer, generation, research, connectors. | 264 |
| App | `lead-app` | Every surface: the web UI, the desktop and Android shells, installers and updates, deep links, mobile integration, the packaging pipeline. | 191 |

## Contracts

- **Core → Tools**: the event chain (append, read, order), the control frames,
  identity, env snapshots, peer/transport links. Tools never writes the chain
  outside the append API and never opens its own socket.
- **Tools → Core**: the agent event stream and tool results; a turn's appends
  go through the turn store so one writer per turn stays true.
- **Core → App**: `state`, `append`, `stream`, `queue`, `ask_user`,
  `jobs_finished` frames; files/backups under `~/.Roan`.
- **App → Core**: control requests (`send`, `stop`, `approve`, `select_session`,
  `settings_*`, `sync_*`, …) and the peer/invite screens.
- **Tools → App**: the text of tool cards, diffs, charts and approvals; the app
  renders what the daemon pushed, it never re-derives the chain.
- **App → Tools**: nothing directly; UI actions are control frames that the
  daemon turns into tool/agent behaviour.
- Shared contracts: `src/types.ts` (agent/tool), `src/daemon/control-protocol.ts`
  (daemon/app), `src/chain/store.ts` (events). Owned by one seam above; the other
  asks before changing the shape.

## Definition of done, per seam

- **Core**: the integration suite green (`tests/integration/*`), the chain/order
  and chaos tests green, a device proof for anything that changes sync or the
  Android service, and `docs/chain.md`/`docs/protocol.md` updated in the same
  merge.
- **Tools**: typecheck, unit and turn-level tests green (a real runner turn with
  the stub model for every tool route), `tests/integration/two-daemons.test.ts`
  when a tool is addressed, docs/providers/tools docs updated.
- **App**: typecheck, web tests and web build green, a screenshot from the
  emulator for layout/shell changes, the published-APK check when the shell
  changes, and `docs/app/*` updated.
- **Every seam**: main stays green, the reviewed-merge gate is obeyed, no
  unproven row is marked PROVEN in `docs/manager/truth.md`.

## Path rules

### Core — 11 path rules

- `src/chain/`
- `src/sync/`
- `src/transport/`
- `src/protocol/`
- `src/env/`
- `src/workspace/`
- `src/net/`
- `src/cron/`
- `src/testing/`
- `src/version.ts`
- `src/daemon/`

### Tools — 54 path rules

- `src/agent.ts`
- `src/agent.test.ts`
- `src/tools.ts`
- `src/tools/`
- `src/safety/`
- `src/turn/`
- `src/providers/`
- `src/provider.ts`
- `src/context/`
- `src/types.ts`
- `src/config.ts`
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
- `src/sudo/`
- `src/codeintel/`
- `src/voice/`
- `src/stt/`
- `src/side/`
- `src/gitpanel/`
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

### App — 6 path rules

- `web/`
- `src-tauri/`
- `src/mobile/`
- `src/packaging/`
- `src/deeplink.ts`
- `src/deeplink.test.ts`

Outside the three seams (manager-owned until assigned): `docs/`, `scripts/`, `.github/`, `cli/`, `sdk/`.
