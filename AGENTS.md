# AGENTS.md

Instructions for any agent working in this repository. Read this before changing
code. The design rationale lives in `PLAN.md`; this file is the rulebook.

## What this is

Roan is one agent spread over several machines. The core loop, the chain, remote
tools, the daemon and the apps all exist; `docs/manager/truth.md` is the single status list: one row per claim,
every row with a file, test or device proof.
`PLAN.md` holds the design and the reasons behind it.

The interface is an app you open: a desktop app on your machines, the same app on
your phone.

The product is called Roan.

## Ground rules

These are not style preferences. Breaking one of them means the design is broken,
even if the tests pass.

1. **No central service.** No node owns a session, and no component may assume it
   does. There is no gateway, no hub, no dispatcher.
2. **The session is an event chain, and the conversation is everywhere.** Ordered
   events with a sender. A session has an ID, not an address. Every node holds the
   whole conversation, so there is nothing that "lives" on one machine and nothing
   may address a session "on machine X".
3. **One writer per turn.** Only the node running the turn appends events. The others
   read and send requests. Two nodes may not run a turn at the same time.
4. **The turn runs where the user typed.** Never forward a whole turn to another
   machine to "execute it there". Tools are distributed, sessions are not.
5. **Every tool call is addressed.** A tool is not a local function: the call names
   the machine it runs on, and "here" is only a default. On the phone, "look in the
   folder on my PC" must reach a tool that runs on the PC with that path — it may
   never degrade into a local `list_dir` that answers about the phone's own disk.
   That also means a path implies its machine: `/home/roan/...` belongs to the node
   that owns it. There is one toolset, executed somewhere; a tool that can only ever
   run on the machine that defined it is not a tool. This is the requirement, not
   yet the whole implementation: today `run_on_node` (and an addressed
   `@node:path` mention, fetched over the same relay) is the explicit addressing
   path, and an ordinary tool call still runs on the node running the turn.
   Closing that gap is open work (see `docs/manager/truth.md`); do not describe
   the current state as if every call were already addressed, and do not add a
   new unaddressed path on the excuse that the old ones exist.
6. **The core is renderer-agnostic.** `src/agent.ts`, `src/provider.ts`, `src/tools.ts`
   and `src/types.ts` must not import anything that renders. The only way out of the
   core is the `AgentEvent` stream.
7. **The config travels, including the model key.** Every instance has to be able to
   run a turn on its own, so `config.json` — base URL, model, provider and the API
   key — is part of the env that goes into the chain and every device adopts it. A
   key that is not in the chain means that device cannot answer. What stays local
   is `secrets/`: the node id, the peer token and the per-device control
   credential are per machine, and never travel.
   Never put a key in a commit, a log line or an error message — a key in a log
   line is a leaked key.
8. **Everything happens in the app, on a screen.** A feature the owner can
   set or see has a button or a page. The slash menu is a shortcut to those
   and to the owner's own commands; it is never the only way to do something.
   The rest of this rule: Roan ships as a desktop app (Windows, macOS,
   Linux) and a phone app (Android), built from one UI codebase. Starting, joining,
   inviting a machine, choosing a provider and a model, and approving a tool call are
   screens in that app. Dev scripts (`npm run build`, `typecheck`) are for us.
9. **Everything is synced. Everything.** Whatever lives in `~/.Roan` is the same
   on every device of the chain: conversations, config, model and helper models,
   keys, sign-ins and tokens for connections, skills, memory, commands, tool
   rules, permissions and every switch in Settings. A setting changed on the
   phone is changed on the PC and the server.

   Exactly two kinds of *user* state are not synced:
   - `~/.Roan/workspace/`, the local workspace folder of one machine;
   - anything outside `~/.Roan`.

   That is the whole list. A new feature never adds to it: if it has state, the
   state is synced. Do not keep something "per device" because it seemed safer
   or simpler, and do not store it in a place the chain does not carry. What a
   machine holds only while it runs (a running process, an open socket, a cache,
   a log) is not state and is not what this rule is about.

   Two folders are the syncing mechanism itself, not user state, and are local
   for that reason only: `secrets/` (this device's identity, the peer token and
   the control credential — the things that tell devices apart and prove this
   device to itself; syncing them would erase the distinction they exist to
   make) and `state/` (this device's copy of the chain, `state/chain.db`, plus
   per-device records such as the hooks-trust approval). Nothing the owner sets
   or saves may live in either. Connector tokens used to live under
   `secrets/connectors/`; they now live in the synced env (`github.json`,
   `mcp/tokens/`, set on the Connections/Integrations screens), legacy files
   are migrated at boot on a chain member and parked aside on join, and no
   new key, token or sign-in goes in `secrets/`.
10. **Joining adopts the chain.** When you join a chain, that chain's data becomes
   yours: its sessions, its env, its skills. Your device does not merge its local
   state into the chain and does not push it up. The only way local data becomes
   chain data is **creating a new chain**, and that happens once per person. Before
   joining replaces the local state, park it aside so nothing is lost silently.
11. **English only, always.** All code and all documentation in this repository
   are written in English: identifiers, comments, test names, strings, log
   lines, prompts, commit messages, UI copy and every document. New text is
   English the moment it is written; a translation is never "for later". The
   one exception is the writing-style skill, which has an upstream: do not
   translate or edit it.

## Layout

```
src/types.ts       AgentEvent union, ChatMessage, Tool, ToolContext
src/tools.ts       read_file, write_file, list_dir, run_shell + path guard
src/provider.ts    OpenAI-compatible chat re-export (adapters live in src/providers/)
src/agent.ts       the loop: model → tool → model, emits AgentEvent
src/context/prompt.ts  system prompt; src/daemon/settings.ts  settings
src/daemon/main.ts started by the app; the daemon is split across
                   main.ts (boot), turns.ts, requests.ts, replication.ts,
                   state.ts and context.ts — main.ts alone is not the daemon
```

The core has no renderer: UI code lives in `web/` and the app shell in `src-tauri/`.

The interface ships as apps: one desktop app and one phone app built from the same
frontend code, bundled inside the binary. It is opened, not visited.

`PLAN.md` is the design document. `README.md` is the front door. If behaviour
changes, both change in the same commit.

## Commands

```bash
npm run typecheck   # tsc --noEmit, must be clean
npm run build       # tsc -p tsconfig.json → dist/
npm test            # node --test over dist/** (unit, after build)
npx tsx --test tests/*.test.ts             # source/walking suite
npx tsx --test tests/integration/*.test.ts # integration (1 skipped: conflict semantics)
npm --prefix web test                      # web suite (vitest)
npm run ownership   # ownership map check; npm run status prints tree facts
npm run check:docs  # frame/event/SDK doc coverage + markdown links (scripts/check-docs.mjs)
npm run check:release # version copies + Tauri config + workflow/script audit
npm run check:deps    # reviewed dependency sets, lockfile integrity, license allowlist
npm run scan:secrets  # secret scan of the tracked tree and git history (redacted findings)
npm run perf:budget   # perf bench with CI budgets (needs a build first)
npm run changelog -- --from <tag> --out CHANGELOG.md  # regenerate the changelog
```

These are developer tools, not a product interface: nothing here is a command the
user runs. End-to-end checks drive the daemon directly in a test with a stub
OpenAI-compatible server, never a shipped `-p` flag. Never put a real API key in a
test or a script.

## Code conventions

- English only, always — see ground rule 11. That includes identifiers and UI
  copy, not just prose.
- TypeScript strict, plus `noUncheckedIndexedAccess`. Indexed access is `T | undefined`;
  handle it instead of asserting.
- ESM with NodeNext: relative imports end in `.js`, even in `.ts` files.
- No `any`. Use `unknown` and narrow it.
- Throw `Error` with a message that says what failed and on what input. The caller
  turns it into an `error` event; the core never prints.
- No `console.log` in the core. Output is events.
- One concern per file. When a file passes ~200 lines, split it rather than adding a
  section.
- New dependency? Ask first. `ws` is the only runtime dependency of the daemon
  so far (the web bundle has its own React/Tauri dependencies in `web/`).

## Do not

- Commit `dist/` or `node_modules/`; both are ignored on purpose.
- Commit keys, tokens, personal absolute paths, or server addresses.
- Add a second interface of any kind. There is one: the app.
- Let a joining device push its local state into the chain. Join adopts; only a new
  chain seeds.
- Restructure `src/` or rename an event type without updating `PLAN.md`.
- Add a feature that assumes a server exists.
- Add a "prompts" folder or similar third home for instructions. Always true →
  `AGENTS.md`; sometimes true → a skill.

## Definition of done

Typecheck clean, build clean, exercised end-to-end against the stub (not just
compiled), and docs updated when behaviour changed. A change that was never run is
not done.