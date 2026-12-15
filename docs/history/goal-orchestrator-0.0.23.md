> **History (superseded):** a dated record of its moment, kept because it
> explains decisions. It is not current status; the single status list is
> [docs/manager/truth.md](../manager/truth.md).

# The orchestrator command — one paste, all 34 features in it

Self-contained: the features are in the command itself. `docs/goals-0.0.23.md`
remains only as reference; this command needs nothing else.

```
Roan 0.0.23 in one run: you are the orchestrator. You have 34 features built by subagents, wave by wave, and you accept nothing as done before the proof is green. Repo /home/roan/Roan. No push, no tag, no emulator except with feature 33.

You implement nothing yourself, except integration fixes that no child can do (note them as such). You keep docs/goals-progress.md up to date: per feature the status (pending / in-progress / done / blocked), new tests, attempts, and for blocked the reason.

The 34 features (the "done when" is the acceptance, nothing more and nothing less):

1. Sync backflow — locally appended events after a join must reach the joiner; done when three throwaway daemons have each other's branch in their own chain DB and the mirror order per node is correct. Plus presence: the own node may not show "offline" while the daemon is running.
2. Seq regrouping — deterministic order (ts, nodeId, id) so that N nodes converge; done when tests with 3 and 4 simultaneous writers produce identical chains.
3. Updater with feed — latest.json + update bundle served locally; updater sees, downloads, installs, restarts; done when feed parse tests are green and the UI shows unreachability honestly.
4. Installers and signing — really start the Linux AppImage; keystore script and checklist for Windows/macOS (without logging secrets); done when the AppImage runs and docs/release.md is correct.
5. Plan mode — read-only plan with approval; done when writing tools are blocked until approve and work again after.
6. Auto-memory — after session end distill at most three facts as memory events with dedupe; MEMORY.md folds from them; done when the distillation, dedupe and fold tests are green.
7. Goals and standing orders — goal event, panel, and the goal travels along as context on a new session; done when it folds, comes along and closes.
8. Effort levels — low/normal/high per conversation to the provider where it supports it; done when the mapping per provider is tested and unknown providers ignore it.
9. Cost and tokens — usage per turn in turn_end, visible under the answer and as a session total; done when usage folds and unknown usage gives no line.
10. Background tasks — wire cron with a schedule, panel and a run as a separate session plus notification; done when schedule parse and run session are tested.
11. Voice input — mic button and a local STT provider via the same plugin shape as web; done when provider selection and the honest error without a mic are tested.
12. Import — import AGENTS.md, CLAUDE.md, .cursorrules and OpenClaw files as an env snapshot without overwriting anything; done when the parser and snapshot test are green.
13. Steer mid-turn — add a message to a running turn after the last tool call; done when the steer arrives and the role order stays valid.
14. Deep research — multiple search queries, reading pages, sources with citations and a report as an artifact, bounded; done when the planner loop with a stub provider is green.
15. Device control — a command on an own node via the peer connection with allowlist and approval; done when an action without approval is refused.
16. Side questions and queueing — a question without polluting the main context, and messages in a queue during a turn; done when queue order and context isolation are tested.
17. Sharing and exporting — a standalone HTML export next to the chain and the markdown export with a header; done when the export contains only the conversation and no secrets.
18. Archive and temporary chats — archive, tombstone on delete, ephemeral chats; done when ephemeral publishes nothing and a tombstone hides without erasing.
19. Safety — OS sandbox for run_shell where available, elevated execution with audit event, and tool results marked as data; done when all three layers are tested, including a malicious page.
20. Knowledge — memory search over the chain DB with source, and projects as a folder plus instructions in the env snapshot; done when search results have a source and the project context is in the prompt.
21. Commands and hooks — command events with prompt, and plugin hooks (pre/post tool, pre/post turn); done when a command expands and a broken hook does not break the turn.
22. Server and SDK — the control API with version and auth documented, a typed client in the repo, and deferred tools; done when the SDK works against a throwaway daemon and a deferred schema resolves.
23. Learning and roles — a skill proposal that only becomes active after approval, planner and executor model per task, a cheap model for side tasks; done when the proposal stays inactive until approve and the role choice per task works.
24. Browser — CDP: navigate, read, click, screenshot; done when it works against a local test page and gives an honest error without a browser.
25. Computer use — screenshot and mouse/keyboard only with a grant event per session; done when an action without a grant is refused.
26. Generation — image generation via the plugin shape with the result as an attachment, video and music as a separate capability; done when provider selection and attachment landing are tested.
27. Voice conversation — STT plus TTS in a loop that listens again after every answer, always stoppable; done when the loop starts and stops and a failing TTS reports honestly.
28. Workplace — view and open the workspace in the app, and an analysis tool that reads CSV/JSON and returns a chart spec; done when paths outside the workspace are refused and the chart spec parses.
29. Code and git — code intelligence or an honest "not available", diffs in the UI, a git panel, worktree isolation and CI status; done when diff render and git status parse are tested.
30. Surfaces — CLI/TUI over the control socket, headless scripting, keybinds, natural-language config, accessibility, deep links and artifacts; done when CLI parse and deeplink router are tested.
31. Connections — a signed incoming webhook, an outgoing webhook at session end, a GitHub read-only connector with token in secrets, and an A2A stub with explanation; done when the signature check works and a token is never logged.
32. Cleanup and docs — TODO.md and docs/feature-groups.md to the real state, dead code gone, every plugin documented; done when the suites are green and the docs are correct.
33. Proof round — emulator plus mocks, seven screenshots (web search with source, photo, blob file above 512 kB back via adb, auto-title, edit own message, MCP with approval, Sync with two nodes), apk 0.0.23 arm64 with md5, and phone sync in both directions.
34. Final report — one line with proof per feature, what stayed open, the feature-groups state, links, and the notice that nothing has been pushed.

Method:
1. Wave layout with non-overlapping file areas, at most 5 subagents per wave: 1-4, 5-10, 11-15, 16-18, 19-23, 24-27, 28-31, 32. Never the same module with two children at once.
2. Every subagent gets its feature text above verbatim, its file area, and this contract: "You are only done when the done-when rule is demonstrably green: new tests plus `npx tsc -p tsconfig.json --noEmit`, `npm run build`, `node --test $(find dist -name \"*.test.js\")`, `npx tsx --test tests/*.test.ts`, and `cd web && npx tsc -p tsconfig.json --noEmit && npx vitest run`, with real output in your report. Stay within your area. No push, no tag, no emulator, no apk. Report DONE only with green output, otherwise NOT DONE with the exact error."
3. After every wave you verify yourself: run the suites, look at `git diff --stat`, read the new tests and repeat the done-when rule per feature. If something fails, spawn a fix subagent with the exact error, at most three attempts per feature; after that blocked with a reason and on to the next wave. Never approve silently.
4. Update the ledger after every wave and commit locally (`git add -A && git commit`). Never push.
5. Feature 33 and 34 may go as a subagent, but you check the artifacts yourself: files exist, md5 is correct, screenshots are on disk.
6. Final delivery: docs/goals-progress.md with the definitive state, the final report, and 3 lines of status (what works / what does not / what I should know) plus how many features are blocked and why.

You work independently, without asking me anything; report only real blockers. No push, no tag. AT THE END OF THIS RUN: 3 lines of status. No next /goal — this run is the day.
```
