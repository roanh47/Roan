> **History (superseded):** a dated record of its moment, kept because it
> explains decisions. It is not current status; the single status list is
> [docs/manager/truth.md](../manager/truth.md).

# Feature map — where things live in the code

Every feature, every baseline gap and every round from `TODO.md` and
`docs/feature-groups.md` with the place where it lives or will land.
Lanes: **[B]**aseline = the bar (no feature, but mandatory) · **[F]**eature =
new capability · ✔ = works today on a real machine.

```
Roan/
├── TODO.md                     rounds 1 · 1c · 2a · 2b + the baseline hygiene lane
├── PLAN.md                     starting order + proof standards
├── docs/
│   ├── feature-groups.md       114 concepts, 23 surfaces, two lanes
│   ├── feature-parity.md      removed; see manager/truth.md
│   ├── research/features/      1,024 sourced rows from 23 harnesses
│   ├── protocol.md + chain.md  frames, chain, append-only, req correlation
│   ├── invite-flow.md         join v1/v2, hosts list, handshake
│   └── webui.md               the pass-through (webui.mjs)
│
├── src/                        THE AGENT
│   ├── agent.ts                turn loop ✔, small-talk guard ✔, step budget notice ✔
│   ├── config.ts               config layers (defaults/env/file) ✔
│   ├── context/
│   │   ├── prompt.ts           prompt building ✔ — [B] writing style as a rule → round 2a
│   │   ├── memory.ts           memory distillation — [F] auto-memory → SOON
│   │   └── skills.ts           skill reader — [F] skills travel along → round 2a
│   ├── cron/jobs.ts            scheduled tasks ✔ — [F] to foreground → 2b
│   └── providers/
│       ├── live.ts             304 live presets from models.dev ✔ [B]
│       └── openai-compat.ts    streaming + tool_calls ✔ [B]
│
├── src/chain/                  THE CHAIN
│   ├── store.ts + schema.ts    append-only chain + WAL ✔
│   ├── sessions.ts             sessions + titles ✔ — [B] renaming → 1c · [B] searching → 2a
│   ├── search.ts               chain search library ✔ (no Ctrl-K yet)
│   ├── export.ts               export library ✔ — [B] the button → 2b
│   ├── summary.ts              chain summary — [F] compaction → round 2a
│   ├── verify.ts + lockfile.ts+gc.ts   proof + lock + cleanup ✔
│   └── nodes.ts                node registry ✔ [B] remote pairing
│
├── src/daemon/                 THE HOUSE
│   ├── main.ts                 facade: control, invites v2 ✔, announce, join, migrate
│   ├── control.ts + control-protocol.ts   frames, req correlation ✔, join code v1/v2 ✔
│   ├── peers.ts                peer link + token/chain handshake ✔ — [B] tailscale bind → 1c
│   ├── advertise.ts            every route in the invite, tailnet first ✔ (18 Nov)
│   ├── discovery.ts            tailscale scan: find each other without a code ✔
│   ├── turn-runner.ts          turn_start/end, step registration ✔ [B]
│   ├── paths.ts                ~/.Roan + migrate ✔ — [B] state/ separation → round 2a
│   ├── history.ts + settings.ts + singleton.ts + autostart.ts
│   └── (2b) shutdown path — the SIGABRT still lives here
│
├── web/src/                    THE SURFACE
│   ├── App.tsx                 header, dock ✔, stuck report ✔, onboarding, join field
│   ├── components/Transcript.tsx   bubbles, internal steps ✔, Copy ✔, Regenerate ✔
│   │                           — [B] edit own message → 1 follow-up
│   ├── components/Markdown.tsx + markdown.ts   markdown ✔
│   ├── components/ModelSheet.tsx + panels/ProvidersPanel.tsx   key/model-flow ✔
│   ├── chain.ts                turnPhase ✔, turnQuietMs ✔, req ✔
│   ├── styles.css              theme ✔ — [B] status bar Android-only → 1c
│   │                           — [B] icon size the same everywhere → 1c
│   └── (SOON) images, search bar Ctrl-K, export button
│
├── src-tauri/                  THE SHELLS
│   ├── src/lib.rs              desktop + sidecar ✔
│   └── android/
│       ├── RoanNode.kt         JNI + legacy rename ✔ — [F] foreground → 2b
│       ├── start-node.cpp      the node thread ✔ — [F] clean shutdown → 2b
│       └── MainActivity        status bar style — [B] app class → 1c
│
├── scripts/                    THE TOOLING
│   ├── android-daemon.sh       dual-ABI bundle ✔ (arm64+x86_64)
│   ├── webui.mjs               page + /ws pass-through ✔
│   ├── bundle-daemon.mjs       2.9 MB daemon ✔
│   └── build-local.sh + smoke.sh + check-artifacts.sh
│
└── tests/                      separate suite (57) next to npm test (510)
    ├── paths-migration.test.ts ✔ · release-assets.test.ts ✔
    ├── invite.test.ts + turn.test.ts
    └── (new tests per round at the behaviour, not at the source)

Outside the repo: ~/.config/systemd/user/roan-daemon.service (bind 100.64.0.1,
ROAN_HOME=~/.roan) + roan-webui.service (ROAN_CONTROL_URL) — the production server.
```

Things not yet made (web search, starting MCP, browser, generation) have
no file yet: they come as `src/tools/` + a place in the turn loop, per
SOON item when the time comes.
