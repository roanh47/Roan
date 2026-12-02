# What Roan is missing

Date: 2026-12-02. Owner: the project owner. This answers one question plainly:
**what does Roan not have?** It is a code-verified registry, not a doc summary.

Method: the 1,024 sourced rows in `docs/research/features/` were collapsed onto
the 114 concepts in `docs/history/feature-groups.md`, then six parallel audits
checked every concept against the current tree (`src/`, `web/src/`, `src-tauri/`)
and against the nine ground rules in `AGENTS.md`. Where the earlier docs disagree
with the code, the code wins and the disagreement is listed in §5.

State legend:
- **MISSING** — no implementation anywhere; a user cannot have the feature.
- **UNREACHABLE** — code exists (often tested) but no caller: no registered tool,
  no daemon frame, no mounted screen, no registered scheme. The user cannot have it.
- **UNPROVEN** — reachable in code, but no test, CI run or device proof.
- **DELIBERATE** — rejected by a ground rule; listed so it stops being asked about.

## The numbers

| | Count |
|---|---|
| Missing entirely | 69 |
| Built but unreachable | 46 |
| Wired but unproven | 35 |
| Deliberately out | 18 |
| **Real gaps (missing + unreachable)** | **115** |

The tracker says 56 of 114 concepts are "done". That means "a module exists", not
"the owner can use it". Forty-six open concepts are already written and merely
unplugged, and 10 rows marked DONE are not reachable at all (§5).

---

## 1. Missing entirely (no code) — 69

### 1.1 The agent cannot edit code like a coding harness

The file libraries exist (§2). These are the parts with no implementation at all.

| Feature | Who has it | Evidence |
|---|---|---|
| `edit_file` / anchored edit tool | Claude Code, Codex, opencode, Cursor, Cline, Aider, Oh My Pi | no file; only name strings in `src/tools/policy.ts`, `src/tools/dry-run.ts` |
| PTY / persistent interactive terminal | DeepSeek Harness, OpenHands | no PTY anywhere; `ws` is the only dependency |
| Interactive terminal **pane in the app** | Claude Code, Codex, OpenHands, Zed | no `terminal` in `web/src`; shell output is tool cards |
| Git commit / branch / PR / review / worktree flows | Claude Code, Codex, opencode, Aider, Qwen | no file; `src/tools/git.ts` deliberately has no write op |
| Code-intelligence / LSP **client** | Claude Code, Copilot CLI, Crush, Oh My Pi | probe module only (`src/codeintel/lsp.ts`); no client process |
| ~~File snapshots inside checkpoints~~ | Claude Code, Cline, Qwen, opencode | **done in 0.1.9**: `src/workspace/snapshot.ts` folds `workspace`/`blob` events to the checkpoint seq and rewinds the shared workspace with it. The local `workspace/` is out of scope by rule 9. |
| Code Mode (model writes code that calls tools) | Claude Code, opencode, OpenClaw | no file |
| Code formatters after edits | opencode | no file |
| Auto-lint / auto-test after edits | Aider | no file (only the generic `after_tool` hook seam) |
| Output styles (concise / explanatory / learning) | Claude Code | no file |
| Fast / ultrafast speed mode | Claude Code, Codex | no switch or service tier |
| Read-only file sets (protect reference files) | Aider | no per-file view-only rule |

### 1.2 Conversations lose half the reference-app behaviour

| Feature | Who has it | Evidence |
|---|---|---|
| Edit a sent message → branch from there | ChatGPT, Claude, Gemini | tapping a bubble only re-prefills the composer (`Transcript.tsx`) |
| Live token streaming into the transcript | ChatGPT, Claude, Gemini | deltas collapsed into one `assistant` event at turn end (`turn-runner.ts`) |
| Session tabs / multi-session switcher | opencode, Claude Code, Codex | no file; the drawer switches one session at a time |
| Tree view of conversation branches | Pi | `branchOf` is stored, never rendered |
| Read-only share links (hosted, revocable) | ChatGPT, Claude, OpenClaw, Pi, Amp | no file; only a local HTML export |
| Session recaps / daily brief | Claude Code, Codex, Claude app | no file |
| Per-conversation cost total | Claude Code, Codex | usage is per turn and chain-wide only |
| Ask-user / clarify tool (structured mid-turn question) | OpenClaw, Antigravity `/grill-me` | no file; approval cards are binary |
| Math / LaTeX rendering | Claude app | no file |
| Mermaid diagrams | OpenClaw | no file |
| Artifacts / canvas / side documents | Claude, Gemini, ChatGPT | no file |

### 1.3 Models, reasoning and cost

| Feature | Who has it | Evidence |
|---|---|---|
| ~~Per-conversation model~~ | opencode, Antigravity, ChatGPT | **done in 0.1.5**: `session_model` event, folded before every turn; the model sheet writes it for the conversation, the default stays a setting |
| Cross-provider fallback | OpenClaw | retry reuses the same provider config (`turn-runner.ts`) |
| Google thought parts as reasoning | Gemini, Gemini CLI | Gemini text parts go into the visible answer (`google.ts`) |
| Image input on native Anthropic/Google adapters | Claude, Gemini | images become the string `"[image]"` (`anthropic.ts`, `google.ts`) |
| Prompt caching / cache warming | Aider, Gemini CLI, Qwen, opencode | no `cache_control` anywhere |
| Cheap model for conversation titles | Claude Code, OpenClaw | titles are a string slice (`sessions.ts`) |
| Advisor / critic second-opinion role | Claude Code, OpenHands | `ROLES` has only planner/executor/side |
| Usage-limit / quota handling (reset time, wait, spend cap) | Claude Code, Codex, Gemini CLI | a 429 ends as an error event; `Retry-After` is ignored |
| Ollama / vLLM preset or auto-discovery | opencode, Cline, Zed, Goose, Qwen, OpenHands | not in catalog or presets |
| MCP resources / prompts / MCP Apps | opencode, OpenClaw, Goose | client scope is tools only (`mcp/client.ts`) |
| MCP server self-exposure (Roan as an MCP server) | Claude Code, OpenClaw, Codex | no file |

### 1.4 Safety that actually guards

| Feature | Who has it | Evidence |
|---|---|---|
| Owner policy file (which tool may do what) | Claude Code, opencode, Gemini CLI | no file; `defaultPolicy` is hardcoded |
| Default-ask posture (write/shell ask before running) | opencode, Claude Code, Antigravity | default rule is `{enabled:true, ask:false}` (`src/chain/gates.ts`) |
| Per-project / per-folder trust | Claude Code, Copilot CLI, Gemini CLI | one global full-disk switch instead |
| Home-file protection (agent may not write `~/.Roan` content files) | Claude Code, Cline, Qwen | prompt-only (`src/context/places.ts`) |
| Ignore files (`.clineignore`, QwenIgnore, `.rooignore`, `.gitignore` rules) | Cline, Qwen, Roo, Claude Code | no reader; glob/tree hardcode `node_modules`/`.git` |
| Hooks trust gate (chain-carried `hooks.json` runs shell everywhere) | Claude Code, DeepSeek Harness | hooks run unapproved on every device |
| Plugin host isolation | Hermes, DeepSeek Harness | plugins run in-process with the daemon's fs/net |
| Per-device control-socket credential | OpenClaw, DeepSeek Harness | address-based only; anyone on the tailnet can approve/deny |
| Relayed tool call re-checked on the executing node | — | executor runs raw tools; only the origin guards |
| Auto-review of commands before running | Codex | no file (a reviewer agent is a second agent; track as LATER, not now) |

### 1.5 Surfaces, integrations and platform

| Feature | Who has it | Evidence |
|---|---|---|
| Push notifications (off-device) | ChatGPT, Claude | no FCM/APNs code |
| OS notification quiet hours | Claude, OpenClaw | no file |
| Desktop OS notification on turn done | Codex, Claude | Android only via log-tailing |
| TUI | every CLI harness | CLI exists, no TUI |
| Light / system theme | Claude Code, Gemini CLI, opencode | one dark palette (`theme.ts`) |
| Configurable keybindings / vim mode | Claude Code, Gemini CLI, opencode | only Ctrl-K; no config |
| Natural-language settings | Crush | no file |
| Onboarding wizard (identity interview) | OpenClaw, Antigravity | gate + bootstrap files only |
| Plugins page (install/enable/disable/observe) | Claude Code, opencode | no screen, no frame |
| Hooks screen | Claude Code | hooks fire; no screen |
| Task-list screen, synced | Claude Code, Roo | `todo` tool; list is daemon memory, never chain state |
| Crash reporting / crash store | Claude Code, Hermes | only SIGINT/SIGTERM handlers |
| Release channels (stable / beta) | Claude Code, Gemini CLI | prereleases refused; no channel switch |
| Code signing (Windows / macOS) | most | unsigned MSI/dmg; Android only is signed |
| Published release / npm package / `bin` | most | CI builds artifacts; nothing published; CLI runs via `npx tsx` |
| libnode packaged per ABI | — | arm64 only; x86_64 emulator has no daemon |
| Relay for partial-mesh chains | OpenClaw-shaped products | no forwarding hop |
| Kanban / task board | Claude, Hermes | no file |

### 1.6 The product's own design rules are not implemented

These are missing because `AGENTS.md` promises them and the code does not do them.

| Rule | What is missing | Evidence |
|---|---|---|
| **5 — every tool call is addressed, a path implies its machine** | Tool calls are local functions; the only cross-node path is the explicit `run_on_node`. A path like `/home/roan/x` does not route to the node that owns it; there is one toolset only by hand. | `src/daemon/relay.ts` (explicit tool), no path→node router |
| **7 — the config travels, including the model key** | The key is stripped from `config.json` before the env is packed, so a device that joins cannot answer. Meanwhile `providers.json` keys *do* travel — the docs disagree with both. | `src/env/pack.ts` redacts `apiKey`; `main.ts` comment claims it travels |
| **9 — everything in `~/.Roan` is synced except `workspace/`** | ~~The task list is an in-memory map~~ (fixed 0.1.6: `todo` events, chain state); `plugins/` is per-device; `exports/` and `web.json` are per-device; connector tokens live in `secrets/` (which rule 7 forbids). | `plugins/loader.ts`; `env/types.ts`; `connectors/secrets.ts` |
| **10 — joining adopts, and local state is parked aside first** | Join refuses a device already on another chain instead of parking the old identity and history aside and adopting the new chain. | `main.ts onJoin` |
| **8 — everything happens in the app, on a screen** | No screens for: plugins, hooks, release channels, full-disk access in the model sheet, the fallback/helper model in the model sheet. (The agent's task list got its screen in 0.1.6.) | no frame/panel in `App.tsx` |
| **2/3 — one writer per turn, and a chain that converges** | Two nodes writing the same seq while apart keep both events in a different order on each side; the session stops "conflicted". No deterministic conflict rule exists. | `src/sync/replicate.ts`; skipped test in `tests/integration/sync-two-nodes.test.ts` |
| **config, two homes** | The server runs from `~/.roan` while `~/.Roan` exists with an empty state; any process without `ROAN_HOME` sees an empty home and creates a new chain. | systemd unit; `src/daemon/paths.ts` |

---

## 2. Built but unreachable (the module graveyard) — 46

Written, often unit-tested, and nothing reaches it. This is the cheapest category to close.

| Feature | Evidence (no caller) |
|---|---|
| `apply_patch` (exact-text patch + unified diff) | `src/tools/patch.ts` |
| `glob` | `src/tools/glob.ts` |
| `grep` | `src/tools/search.ts` |
| `read_many` | `src/tools/read-many.ts` |
| `outline` | `src/tools/outline.ts` |
| `tree` | `src/tools/tree.ts` |
| `stat` | `src/tools/stat.ts` |
| `hash` | `src/tools/hash.ts` |
| `move`, `mkdir`, `delete_file` | `src/tools/move.ts`, `mkdir.ts`, `delete.ts` |
| Git read helpers (status/diff/log) | `src/tools/git.ts`, `src/gitpanel/status.ts` |
| Hardened shell (process group, output cap, abort) | `src/tools/exec.ts` — live shell is bare `exec` |
| Policy engine `decide()` | `src/tools/policy.ts` |
| Dry-run preview | `src/tools/dry-run.ts` |
| Elevated execution (`run_elevated`) | `src/tools/elevated.ts`, `src/safety/elevation.ts` |
| Deferred / searchable tools | `src/tools/deferred.ts` |
| OS sandbox | `src/safety/sandbox.ts` |
| Injection guard, audit log, rate limit | `src/safety/untrusted.ts`, `audit-log.ts`, `rate-limit.ts` |
| Secrets scanner | `src/tools/secrets-scan.ts` |
| Deep research | `src/research/` |
| Image / video / music generation | `src/generate/` |
| Data analysis / chart specs | `src/charts/spec.ts` |
| Code intelligence / LSP | `src/codeintel/lsp.ts` |
| Connectors (GitHub read-only) | `src/connectors/` |
| Webhooks (signed in/out) | `src/webhooks/` |
| Device control between own nodes | `src/sync/device-control.ts` — receiver only, no initiator |
| Projects / knowledge base | `src/knowledge/projects.ts` |
| Dual-model roles (planner/executor/side) | `src/providers/roles.ts` |
| Cost per turn (USD) | `src/providers/usage.ts`; `CostBadge` unmounted |
| Model picker with price/context | `web/src/components/ModelPicker.tsx` |
| Settings panel (model search, `model_set`) | `web/src/panels/SettingsPanel.tsx` |
| Side questions (`/btw`) | `src/side/side-question.ts` |
| Message queueing | `src/side/queue.ts`; `QueueBar` unmounted |
| Archive / delete session actions | frames + fold exist; `SessionRow` unmounted |
| Temporary chats | fold exists; nothing appends `ephemeral` |
| Import from other agents | frames + `ImportPanel` unmounted; `applyImport` never called |
| Git panel | `web/src/panels/GitPanel.tsx` unmounted |
| Diff view | `web/src/components/Diff.tsx` unmounted |
| Command palette / shortcuts | `CommandPalette.tsx`, `Shortcuts.tsx` unmounted |
| Background jobs panel | `web/src/panels/BackgroundPanel.tsx` unmounted |
| Doctor / diagnostics | `src/daemon/health.ts`, `diagnostics.ts` |
| Deep links | `src/deeplink.ts`; scheme never registered |
| Autostart / daemon supervisor | `src/daemon/autostart.ts` |
| TTS read-aloud | `src/voice/tts.ts` |
| Dictation capture | `src/stt/`; mic disabled, no `onRecord` |
| Voice call mode | `src/voice/loop.ts` |
| MCP auto-discovery file | `mcp.json` written, never read |

## 3. Wired but unproven — 35

Reachable in code; no test, CI run or device proof. "It compiles" is the only
evidence. The 0.1.0 pile made this the default state.

| Feature | What is missing |
|---|---|
| Tool guard ("risky shell line asks") | never run on a device |
| Approval flow (request → approve → learned) | no daemon-level test |
| Learned approvals / per-tool rules | fold tested; gating not |
| Slash commands (built-ins + custom) | no daemon-socket e2e |
| Thought block + reasoning event | unit only; no end-to-end |
| Effort picker | frame + panel, no test |
| Skill proposals (propose → approve → install) | unit only |
| Skill usage / curator | counts `skill_view` only; frame untested |
| Memory tool (`add/replace/remove`) | no test; can be clobbered by the turn-end rewrite |
| Memory search | unit only |
| Memory edits / forget | panel → frame → fold untested |
| Goals | fold + prompt tested; no wire proof |
| Steering / stop | steering proven; abort propagation untested |
| Stuck detector | client-side only; the daemon never reports |
| Mini Roans (background, parallel, stop) | unit only; no e2e |
| Auxiliary models / same-provider fallback | daemon call sites untested |
| Provider frames (save/pick/remove, `model_set`, `models_list`) | no tests |
| Anthropic native stream / thinking | no test |
| Image attachments to the model | no request-body test |
| Computer use (Windows/macOS drivers) | fake driver only |
| Browser automation | fake CDP only; app never launches a browser |
| MCP local / remote / OAuth | unit only; no turn proves tools arrive |
| Web search / web fetch | parser tests only |
| Hooks (turn + tool) | unit; spawner untested |
| `run_on_node` relay | no test file; allowlist names tools that do not exist |
| Cron schedules | scheduler tests; missed runs not replayed |
| Desktop background turns (window closed) | desktop kills the sidecar; README claims otherwise |
| Updater | downloads, never installs; no `latest.json` published |
| Import | discover/plan frames; nothing applies |
| Release APK on a real phone | build only |
| Two-workspace placement | built, not proven |
| Onboarding gate | no UI test |
| Accessibility | some aria/reduced-motion; no a11y test |
| Logs (`/log`, Android export) | no test; native shells fetch the wrong origin |
| Sync/chain (0.1.1) | chaos + two-daemon now in CI; phone still unproven |

## 4. Deliberately out (18)

One agent, no central service, no cloud, the app is the product:
multiple agents / agent teams · remote steering (phone as a remote) · teams/orgs/billing ·
cloud account sync · cloud sandboxes/orbs · GPTs/assistant store · IDE extensions & ACP ·
messaging channels (Telegram/Slack/Discord) · subscription sign-in reuse ·
multi-profiles · enterprise SSO/audit · telemetry · i18n · terminal status line ·
inter-agent A2A · ambient room events · consumer verticals · hosted cloud agents.

## 5. Where the docs and rules disagree with the code

| Claim | Reality |
|---|---|
| "File tools (read/write/edit/grep) DONE" | no edit or grep tool is registered |
| "`run_shell` has process group, output cap" | live shell is bare `exec`; the hardened module is unused |
| "Reasoning text never captured" | captured for OpenAI-compatible + Anthropic; unproven |
| "Slash menu unmounted, daemon has no command request" | mounted and expanded |
| "MCP remote OAuth — LATER" | implemented with PKCE/discovery/refresh; unproven |
| "Hooks `before_tool`/`after_tool` never fire" | they fire |
| "Skill approval has no screen" | `SkillProposals` is mounted |
| "Fallback model — LATER" | same-provider fallback is wired, unproven |
| "Usage per turn only" | Usage panel exists; no dollar cost, no per-session total |
| "Background processes/job list not built" | process tool + JobsPanel exist |
| "Themes DONE" | dark only |
| "`apiKey` travels in the env" (rule 7) | it is stripped before packing |
| "Secrets never travel" (docs) | provider keys travel in `providers.json`; rule 7 says they must |
| "`secrets/` holds only the node id" | connector tokens are written there too |
| "Import lands as an env snapshot" | nothing applies an import |
| "The daemon keeps running when the window closes" | desktop kills the sidecar |
| "Status page lists screens" | it counts panel files, including unmounted ones |
| "56/114 done" | true for modules; not for user-reachable features |

## 6. Order of work

1. **0.1.1 (in progress):** sync identity/join, invite head, sync screen, chaos suite
   in CI, then the server+phone soak. No new features.
2. **0.2 — plug in the hands:** register `edit_file`/`apply_patch`, `glob`, `grep`,
   `read_many`, `outline`, `tree`, `delete_file`; put `exec.ts` + `decide()` +
   sandbox behind `run_shell`; make write/shell ask by default; prove each with a
   turn-level test. A wiring week, not a build month.
3. **0.2 — plug in the sessions:** mount `SessionRow` (archive/delete/temp),
   edit-message→branch, queueing, side questions, streaming, and the Sync/Plugins/
   Hooks/Task screens.
4. **0.2 — rule compliance:** key travels in the env; one home; synced task list,
   plugins and exports; park local state aside on join; per-device control auth;
   deterministic conflict rule.
5. **0.3 — the reachable-but-off list:** research, generation, charts, LSP, git
   panel, connectors, webhooks, device-control initiator, doctor, deep links.
6. **0.3 — reference-app polish:** light theme, keybinds, a11y, per-conversation
   model, cross-provider fallback, Google thought parts, image on Anthropic/Google,
   cost display, ask-user tool, path-scoped instructions, multi-root.
7. **Distribution:** publish a release, sign Windows/macOS, ABI split, push, relay.
