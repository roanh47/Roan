> **History (superseded):** a dated record of its moment, kept because it
> explains decisions. It is not current status; the single status list is
> [docs/manager/truth.md](../manager/truth.md).

# Goals for 0.0.23 — the complete clone in one day

Every goal is paste-ready. You paste goal 1; at the end of that run the agent
gives goal 2 back verbatim (it is already ready below — the agent does not need to
invent it, only repeat it). That keeps the loop closed without you having to
come up with anything.

## Fixed rules (apply to every goal, are also in every goal)

- Repo: `/home/roan/Roan`. Branch `main`. **No push, no tag** — pushing starts
  the release build.
- Green proof per goal: `npx tsc -p tsconfig.json --noEmit`, `npm run build`,
  `node --test $(find dist -name "*.test.js")`, `npx tsx --test tests/*.test.ts`,
  `cd web && npx tsc -p tsconfig.json --noEmit && npx vitest run`.
- Everything English in code, comments, logs, test names. UI English; the agent
  may answer in Dutch if the user does.
- Commit locally per goal (`git add -A && git commit`), never push.
- No emulator, no apk, no phone work — except in goal 33.
- The agent works independently, asks nothing, reports only real blockers.
- End of every run: 3 lines (what works / what does not / what you should know) +
  the next /goal verbatim from this file.

---

## Goal 1 — sync backflow and presence

```
Roan goal 1/34: sync breathes in both directions. Repo /home/roan/Roan, no push, no tag, no emulator.

Main issue: locally appended events after a join do not reach the joiner (join-time sync works, incoming events land, the push from the receiving side stays silent). Find the cause in the outgoing sessions (store subscribe versus the store event the control side uses, and the lastSentSeq bookkeeping) and close it. Prove it with three throwaway daemons: B and C write at the same time, all three nodes see each other's branch in their own state (chain DB contains both texts), and the mirror order stays correct (every node keeps its own branch first). Write a script that proves this and make it PASS. Then: the presence bug — the own node shows "offline" in the Sync panel while the daemon runs; liveness may not depend on peer heartbeats alone. Add a unit test for that.

Proof: root and tests suite green, both typechecks clean, the three-daemons script PASS in both directions.

AT THE END: 3 lines of status + the next /goal verbatim from docs/goals-0.0.23.md (goal 2/34), do not rewrite it.
```

## Goal 2 — seq regrouping with more than two nodes

```
Roan goal 2/34: seq regrouping. Repo /home/roan/Roan, no push, no tag, no emulator.

When three or more nodes write at the same time, branches arise that are currently merged pairwise; design and build one regrouping that converges for N nodes: a deterministic order (e.g. (ts, nodeId, id)) so that every node gets the same final chain, with tests that simulate three and four writers at once and prove that all nodes are identical after replay. Document the rule in docs/chain.md.

Proof: new tests (3 and 4 writers) green, full suites green, typechecks clean.

AT THE END: 3 lines of status + goal 3/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 3 — updater for real, with feed

```
Roan goal 3/34: the updater demonstrably works. Repo /home/roan/Roan, no push, no tag.

Build the update feed locally: a latest.json with a second version (0.0.24-test) and an update bundle, served from the machine. Test the updater against that feed on Linux: app sees version, downloads, installs, restarts. Write a test that covers the feed parse and the version comparison (newer/older/equal), and have the UI show the feed status honestly when it is unreachable. No GitHub release.

Proof: feed parse tests green, manual run described with real output, suites green.

AT THE END: 3 lines of status + goal 4/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 4 — installers and signing preparation

```
Roan goal 4/34: every installer starts. Repo /home/roan/Roan, no push, no tag.

Start the Linux AppImage locally (for real, not just build) and record what happens. Prepare signing: a script that creates a release keystore for Android and documents it in CI secrets (without logging secrets), and a checklist for Windows (SmartScreen) and macOS (Gatekeeper/notarization) in docs/release.md. Do not publish a release.

Proof: AppImage started (output/version), checklist in docs, suites green.

AT THE END: 3 lines of status + goal 5/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 5 — plan mode

```
Roan goal 5/34: plan mode. Repo /home/roan/Roan, no push, no tag.

A read-only plan mode: the agent investigates and writes a plan, executes nothing until the user approves the plan. Chain event `plan` (append-only), UI toggle in the composer, and the turn runner refuses writing tools while the mode is active (allowlist: read/search tools are allowed). Tests: plan mode blocks write/exec, approving lifts it, events fold over the chain.

Proof: tests green (blocking + lifting), suites green, typechecks clean.

AT THE END: 3 lines of status + goal 6/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 6 — auto-memory that distills

```
Roan goal 6/34: memory that maintains itself. Repo /home/roan/Roan, no push, no tag.

After a session end the daemon (with the auxiliary model) distills at most three durable facts from the conversation and writes them as a `memory` event to the chain (append-only, with dedupe against existing ones). MEMORY.md in the home folds from those events. UI: memory row in Settings with delete. Tests: distillation prompt parse, dedupe, fold.

Proof: tests green, suites green, typechecks clean.

AT THE END: 3 lines of status + goal 7/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 7 — goals and standing orders

```
Roan goal 7/34: goals. Repo /home/roan/Roan, no push, no tag.

A `goal` event and a Goals panel: a standing instruction with status, which the daemon passes as first context on a new session and whose progress is tracked as `goal_update` events. Close button. Tests: goal folds over the chain, new session gets it, closing works.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 8/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 8 — thinking/effort levels

```
Roan goal 8/34: thinking level. Repo /home/roan/Roan, no push, no tag.

An `effort` setting per conversation (low/normal/high) that goes to the provider where it supports it (reasoning effort / thinking budget) and is visible in the composer. Unknown providers ignore it without error. Tests: mapping per provider, unknown = no parameter.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 9/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 9 — cost and tokens per turn

```
Roan goal 9/34: cost visible. Repo /home/roan/Roan, no push, no tag.

Providers already report usage; store it per turn (prompt/completion tokens) in the `turn_end` event and show it under the answer (Tokens: in/out, and cost if the provider has prices). A session total in the drawer. Tests: usage fold, unknown usage = no line.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 10/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 10 — background tasks

```
Roan goal 10/34: background tasks. Repo /home/roan/Roan, no push, no tag.

Wire up the existing cron module: a task with a schedule (every N hours / time of day), a Background panel to create and stop tasks, and a run that appears as a separate session in the chain. Notification when done via the existing foreground service tick. Tests: schedule parse, run creates session, stopping works.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 11/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 11 — voice input

```
Roan goal 11/34: speech to text. Repo /home/roan/Roan, no push, no tag.

Mic button in the composer (only if the runtime allows it), recording to a local STT provider (whisper.cpp or a configured OpenAI-compat endpoint; no cloud key required if locally available), transcript in the composer as a draft. Provider choice via the same plugin shape as web (ABC + registry). Tests: provider selection, failed recording = honest error.

Proof: tests green, suites green, typechecks clean.

AT THE END: 3 lines of status + goal 12/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 12 — import from other agents

```
Roan goal 12/34: importing. Repo /home/roan/Roan, no push, no tag.

Import existing workspace files from other agents (AGENTS.md, CLAUDE.md, .cursorrules, OpenClaw/SOUL files) into the own home: an import screen that chooses what is included, writes to the chain as an env snapshot, and never overwrites an existing file without confirmation. Tests: parser per format, no overwrite, snapshot travels along.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 13/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 13 — steering during a turn

```
Roan goal 13/34: steering mid-turn. Repo /home/roan/Roan, no push, no tag.

Next to Stop: a "steer" path that adds a message to a running turn as a user message after the last tool call (assistant(tool_calls) → tool → user), without breaking the turn. UI: second button next to Stop while the turn runs. Tests: steer arrives, order stays valid, no second user message in a row.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 14/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 14 — deep research

```
Roan goal 14/34: deep research. Repo /home/roan/Roan, no push, no tag.

A research mode that works with the web plugin: multiple search queries, reading pages with web_fetch, a source list with citations, and a report that arrives in the session as an artifact. Bounded (max N searches, max time) and honest about what it did not find. Tests: planner loop with a stub provider, source dedupe.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 15/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 15 — device control between own nodes

```
Roan goal 15/34: controlling own nodes. Repo /home/roan/Roan, no push, no tag.

A node may execute a command on another own node via the existing peer connection (allowlist of commands, always with approval, result as a chain event). No remote control of foreign machines, only the own chain. Tests: allowlist, approval required, result lands.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 16/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 16 — side questions and message queueing

```
Roan goal 16/34: chat flow. Repo /home/roan/Roan, no push, no tag.

Side questions: ask a question without polluting the main context (separate temporary session, answer back in the chat as a quote). Message queueing: messages you type while the agent works go into a queue and are sent after the turn, visible in the composer. Tests: queue order, side question does not touch the main context.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 17/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 17 — sharing and exporting

```
Roan goal 17/34: sharing. Repo /home/roan/Roan, no push, no tag.

Read-only share link for a conversation: an export that can be placed next to the chain as standalone HTML (local file, no upload), plus the existing markdown export extended with a header (date, model, number of turns). No server, no upload. Tests: HTML export contains only the conversation, no secrets.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 18/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 18 — archive and temporary chats

```
Roan goal 18/34: cleaning up. Repo /home/roan/Roan, no push, no tag.

Archive (hide without erasing), delete (tombstone event, never hard delete), and temporary chats that do not stay in the history (ephemeral flag; events are not published). UI in the drawer. Tests: archive folds, tombstone hides, ephemeral publishes nothing.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 19/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 19 — safety

```
Roan goal 19/34: safety. Repo /home/roan/Roan, no push, no tag.

Three layers: (1) OS sandbox for run_shell where available (bubblewrap/landlock on Linux, sandbox-exec on macOS) with an honest error if it cannot; (2) elevated execution only after explicit approval with its own audit event; (3) injection protection: tool results and web content are marked as data, never as instruction, with a test that simulates a malicious page. Tests per layer.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 20/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 20 — knowledge: memory search and projects

```
Roan goal 20/34: knowledge. Repo /home/roan/Roan, no push, no tag.

Memory search: a tool that searches through memory events and sessions (FTS in the chain DB) and returns results with source. Projects: a project is a folder + instructions that travel along as an env snapshot; the agent can choose a project and gets the instructions as context. Tests: search results with source, project context in the prompt.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 21/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 21 — commands and hooks

```
Roan goal 21/34: commands and hooks. Repo /home/roan/Roan, no push, no tag.

Slash/custom commands: a `command` event with name + prompt, in the composer with `/`, travels over the chain. Lifecycle hooks: plugin hooks (pre/post tool, pre/post turn) via the same plugin context as tools. Tests: command expands, hook fires with the right payload, a broken hook does not break the turn.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 22/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 22 — itself as server and SDK

```
Roan goal 22/34: as a server. Repo /home/roan/Roan, no push, no tag.

Document and stabilize the control API (version, auth, frames) as a headless surface; a small SDK package in the repo (typed client) that can create/send/stream/state. Deferred tools: tool definitions can be loaded lazily (name+summary first, schema on request). Tests: SDK client against a throwaway daemon, deferred schema resolves.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 23/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 23 — self-learning skills and model roles

```
Roan goal 23/34: learning and roles. Repo /home/roan/Roan, no push, no tag.

Self-learning skills: after a successful task the agent can write a skill proposal (SKILL.md) that only becomes active after approval. Dual-model roles: a planner and an executor model per task (config), and a cheap model for side tasks (titles, summaries) with the same fallback chain. Token caching: respect provider-side caching (no context mutation mid-conversation). Tests: skill proposal stays inactive until approval, role choice per task.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 24/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 24 — browser

```
Roan goal 24/34: browser. Repo /home/roan/Roan, no push, no tag.

A browser tool via CDP (Chromium that the app starts itself or an existing endpoint): navigate, read, click, screenshot. All local, no cloud. Availability via the tool registry (check whether CDP is reachable). Tests: against a local test page; no browser = honest error.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 25/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 25 — computer use

```
Roan goal 25/34: computer use. Repo /home/roan/Roan, no push, no tag.

Screenshot + mouse/keyboard on the own machine, only after explicit approval per session (a `computer` grant event), with a visible indicator while it is on. Linux first (X11/Wayland via ydotool/xdotool where available), honest error elsewhere. Tests: grant required, action without grant refused.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 26/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 26 — generation (image, video, music)

```
Roan goal 26/34: generation. Repo /home/roan/Roan, no push, no tag.

Image generation via the same provider plugin shape (ABC + registry): a local backend (ComfyUI or OpenAI-compat /images) and the result as an attachment in the chat. Video/music likewise as a separate capability with the same shape. No cloud obligation; key-only providers only if configured. Tests: provider selection, result lands as an attachment.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 27/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 27 — voice conversations

```
Roan goal 27/34: talking. Repo /home/roan/Roan, no push, no tag.

Live voice mode: STT (from goal 11) + TTS via a provider plugin, with a conversation loop that listens again after every answer. Start only on request, always stoppable. Tests: loop starts/stops, TTS provider fails = honest message.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 28/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 28 — workplace: files and analysis

```
Roan goal 28/34: workplace. Repo /home/roan/Roan, no push, no tag.

File library: view and open the workspace from the app (list, preview, download), only within the workspace. Data analysis: a tool that reads CSV/JSON and returns a chart spec that the UI renders as a chart. Tests: paths outside the workspace refused, chart spec parse.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 29/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 29 — code intelligence and git

```
Roan goal 29/34: code. Repo /home/roan/Roan, no push, no tag.

LSP-like code intelligence (definition/references via a language server if one exists, otherwise an honest "not available"), diffs in the UI for tool results that change files, git panel (status, stage, commit) and worktree isolation for parallel work. CI link: a button that shows the repo's latest run status if configured. Tests: diff render, git status parse.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 30/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 30 — surfaces

```
Roan goal 30/34: surfaces. Repo /home/roan/Roan, no push, no tag.

CLI/TUI over the control socket (thin: chat, sessions, status), headless scripting mode, keybinds/multiline in the app, natural-language config ("set the model to X"), accessibility (labels, focus), deep links (roan://session/<id>) and artifacts/canvas (an adjacent document per session). Tests per surface where meaningful (CLI parse, deeplink router).

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 31/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 31 — connections

```
Roan goal 31/34: connections. Repo /home/roan/Roan, no push, no tag.

Webhooks: incoming trigger (signed) that starts a task; outgoing webhook at session end. Connectors: OAuth account shape (start with one real: GitHub read-only) with tokens in secrets, never in the chain. A2A: at minimum a protocol stub with documentation of why it is not on yet. Tests: signature check, token never logged.

Proof: tests green, suites green.

AT THE END: 3 lines of status + goal 32/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 32 — cleanup and documentation

```
Roan goal 32/34: the finishing touches. Repo /home/roan/Roan, no push, no tag.

Update TODO.md and docs/feature-groups.md to the real state (every line with proof), remove dead code and outdated docs, and make sure every new plugin/provider is in the docs with an example. Root and web tests fully green, both typechecks clean, build clean.

Proof: suites green, docs updated, no dead exports (tsc + grep).

AT THE END: 3 lines of status + goal 33/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 33 — the proof round (emulator, adb, sync, apk)

```
Roan goal 33/34: prove everything on a real screen. Repo /home/roan/Roan, no push, no tag.

Start emulator + mocks (mock-llm 9998, mock-mcp 9750), adb reverse/forward as before. Prove with screenshots in local/proof/round-0.0.23/: (1) the web plugin really searches and names a source, (2) a photo in the chat, (3) a file >512 kB via the blob channel and found back via adb in Download, (4) the conversation named correctly right away, (5) edit own message (tap bubble → composer fills → sent edited), (6) MCP tool with approval, (7) the Sync page with two nodes. Then: build apk 0.0.23 arm64, note md5, copy to local/builds. Finally the phone check: type on the phone, see the message on the server and vice versa.

Proof: screenshots on disk, apk + md5, sync in both directions, suites green.

AT THE END: 3 lines of status + goal 34/34 verbatim from docs/goals-0.0.23.md.
```

## Goal 34 — the final state

```
Roan goal 34/34: closing off. Repo /home/roan/Roan, no push, no tag.

Write the final report: what has been built since goal 1 (one line with proof per goal), what deliberately stayed open, and the full feature-groups state. Check that the tree is clean (git status), that all suites are green, and that local/builds contains the right apk. Give the file browser links for the apk and the proof folder. State explicitly that nothing has been pushed and what is needed to publish 0.0.23 (push + tag v0.0.23).

Proof: suites green, git clean, apk link + md5, proof folder link.

AT THE END: 3 lines of status. No next goal — the day is done.
```
