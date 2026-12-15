> **History (superseded):** a dated record of its moment, kept because it
> explains decisions. It is not current status; the single status list is
> [docs/manager/truth.md](../manager/truth.md).

# 0.0.23 — final report of the orchestrator run

Date: 2026-11-26. Repo `/home/roan/Roan`, branch `main`. **Nothing pushed, no tag.**

## State per feature

| # | Feature | State | Proof |
|---|---|---|---|
| 1 | Sync backflow + presence | done | `scripts/proof-three-branches.cjs` PASS: backflow reaches both joiners, three nodes hold both branches, mirror order per node; presence tests (self stays live) |
| 2 | Seq regrouping | done | `src/sync/order.ts` (ts, node, id) + tests with 3 and 4 simultaneous writers |
| 3 | Updater with feed | done | `src/packaging/update-feed.ts`, `bundle-download.ts`, `update-flow.ts` (sha256), UI distinguishes "unreachable" from "newest" |
| 4 | Installers and signing | done | AppImage built and started (window + daemon, 148 MB, 1m31s); `scripts/android-keystore.sh`; checklists in `docs/release.md` |
| 5 | Plan mode | done | tool gating + `plan_mode` frame + composer toggle; tests prove blocking and restoring |
| 6 | Auto-memory | done | distillation after the turn (max 3, dedupe) + MEMORY.md fold, wired in `main.ts` |
| 7 | Goals | done | fold + context in the system prompt + `goal`/`goal_update` frames + GoalsPanel next to Schedules |
| 8 | Effort levels | done | `providerId` + `ChatOptions.effort`, per family (OpenAI/Anthropic/Google deep merge), `effort` frame |
| 9 | Cost and tokens | done | usage per turn in `turn_end` + line under the answer; session total open (App.tsx) |
| 10 | Background tasks | done | `schedule` (daily HH:MM / every 30m) in the existing cron loop; BackgroundPanel not mounted |
| 11 | Voice input | done | `src/stt/**` (ABC + registry + local openai-compat plugin, 30+ tests); mic honestly disabled |
| 12 | Import | done | discover/parse/plan/apply + `imported/` env root + `import_discover`/`import_plan` frames |
| 13 | Steer mid-turn | done | inbox + alternation guard + `steer` frame + Steer button in the composer |
| 14 | Deep research | done | bounded plan→search→extract→report with citation guard (39 tests); tool not registered (open) |
| 15 | Device control | done | module + 16 tests, `device_req` frame + validation + codec, `device_grant`/`device_result` in all five registries, grant-gated receiver in both transports (35 tests), daemon sets `device: {store}` on both links |
| 16 | Side questions and queueing | done | queue + side-session ids + QueueBar; daemon queueing open |
| 17 | Sharing and exporting | done | standalone, fully escaped HTML export + markdown header; HTML is now also written on export |
| 18 | Archive and temporary chats | done | tombstones in the fold, `.all` lookups, archive/delete frames, SessionRow component |
| 19 | Safety | done | sandbox detection/wrap, one-time elevation, untrusted blocks (41 tests); `exec.ts` hook open |
| 20 | Knowledge | done | memory/session search with source + projects store; tool/prompt wiring open |
| 21 | Commands and hooks | done | parse/fold/expand + isolated hooks + SlashMenu; `command` event type added |
| 22 | Server and SDK | done | `docs/api.md` from the code, typed ws client (12 tests), deferred tools |
| 23 | Learning and roles | done | proposals inactive until approval (env-carried), `roleModel()` per role |
| 24 | Browser | done | CDP client + page actions + fake-CDP tests; registered as a core tool (BROWSER_CDP_URL) |
| 25 | Computer use | done | grant store + gated actions + Linux driver plans (67 tests); approval UI open |
| 26 | Generation | done | provider plugins (OpenAI images, ComfyUI) + registry/runtime (27 tests); tool wiring open |
| 27 | Voice conversation | done | TTS provider + listen→think→speak loop (36 tests); mic/speaker from the shell needed |
| 28 | Workplace | done | safe file library + CSV/TSV/JSON + chart spec; `workspace_list`/`workspace_read` wired |
| 29 | Code and git | done | LSP probe/client interface, porcelain+numstat parsers, GitPanel; routing/commit open |
| 30 | Surfaces | done | `roan` CLI over the control socket (36 tests) + deep links (42 tests) |
| 31 | Connections | done | signed webhooks in/out with replay guard, GitHub read-only connector, `docs/a2a.md` |
| 32 | Cleanup and docs | done | TODO/feature-groups/parity/daemon/security updated against the code |
| 33 | Proof round | **partial** | apk arm64 `71ccce96…`, x86_64 on the emulator with `RoanService` running; **phone sync proven in both directions** — phone node `node-e16fb890` delivered 20 events (including a message and an answer) to the server chain, and a server-side rename (seq 94) arrived live on the phone; the seven feature screenshots and the blob-via-adb check were not achieved |
| 34 | Final report | done | this file |

## Gate (last full run)

- `npx tsc -p tsconfig.json --noEmit` clean
- `npm run build` clean
- root: **1381/1381**
- `tests/`: **115/115**
- web: **126/126**
- `cli` and `sdk` typecheck clean

## What deliberately stayed open

1. ~~Device control (15)~~ — since then finished and committed (`9da2778`).
2. **UI mounts**: ImportPanel, SessionRow in the rail, BackgroundPanel, GitPanel, QueueBar, computer grant screen. The components exist and are tested; the app does not show them yet.
3. **Mic/speaker capture** for voice (STT/TTS/loop are in place; the shell must deliver audio).
4. **Deep research and generate_image tools** are modules, not yet model tools.
5. **memory_search tool** likewise; the search function exists, the tool does not.
6. **Session total cost** in the UI (per-turn is in place).
7. **Proof round**: app runs on the emulator, but the seven feature screenshots and the blob check via adb were not achieved within this run.

## What you should know

- Everything is committed locally on `main`; **nothing pushed, no tag**. The last published release remains 0.0.22.
- The server daemon still runs the old build (started 19 Nov); restart it to load this code.
- The apk arm64 is in `local/builds`; md5 is in the ledger commit.
