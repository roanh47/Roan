# Roan

One agent, several machines. Your PC, your server and your phone sit next to each
other, all running the same agent, all holding the same conversation. No central
server, no head agent, no cloud account.

Roan is its own harness. Its inspiration is Hermes Agent.

```
        PC                    SERVER                PHONE
┌────────────────┐    ┌────────────────┐    ┌────────────────┐
│ agent loop     │    │ agent loop     │    │ agent loop     │
│ tools: files   │◄──►│ tools: services│◄──►│ tools: itself  │
│ the chain      │    │ the chain      │    │ the chain      │
└────────────────┘    └────────────────┘    └────────────────┘
        direct peer links (encrypted by Tailscale;
        plain WebSocket + device credential on a LAN)
```

## What is in this branch (0.1.9)

The branch turns the design into a working node: the daemon (chain, peers,
discovery, one turn at a time), the desktop and Android shells, plan mode,
auto-memory, goals, effort levels, usage per turn, schedules (daily, weekdays,
weekly and one-shot, in local time), steer, scheduled verified backup bundles, corruption recovery and export,
slash commands (including /compact with a preview, and a context meter
against the model's window), the tool guard (risky shell lines always ask, tool hooks),
the workspace panel, the CLI and the SDK — each wired through the
daemon or the app, each with tests.

Deep research, side questions, message queueing, computer use, image
generation, webhooks, connectors (with their tokens and config set on
Settings screens, synced like everything else) and the git panel are wired through the
daemon too, as are desktop notifications, `roan://` deep links, start-at-login,
the per-device control credential, deferred tool schemas, the audit screen,
the tool rate-limit knob, read-aloud/dictation, the hooks and plugins screens,
the git diff view, edit-and-branch and the conversation tree. A render
crash lands on a recovery screen (reload, try again, copy diagnostics)
instead of a blank app. Appearance carries a synced text size and accent
colour next to the theme. The whole app is Catppuccin only — Latte,
Frappé, Macchiato and Mocha flavours, all fourteen accents, Mocha +
pink by default — and the conversation is iMessage-shaped: grouped
bubbles (yours right in the accent, Roan's left), timestamps, a typing
indicator, tapback reactions that stay on the device until the chain
carries them, and a rounded composer pill, with tool cards, approvals
and diffs in the same flow. The model picker stars favorites, remembers
recent picks (both synced), and answers to the arrow keys. Notifications
have per-kind switches and quiet hours next to the master switch.
Settings is searchable, deep items included, and the command palette
finds the same things by the same words. Empty lists say why they are
empty, and the keyboard covers the composer, stopping, regenerating,
switching chats, the model picker, the sidebar and find-in-chats. The
doctor reads as pass/fail checks with a copy-diagnostics button, and the
app checks for an update once at start-up (banner plus a Settings badge;
the manual check stays in About). Answers render math (`$…$`, `$$…$$`, a
safe TeX subset) and mermaid diagrams — flowchart, sequence, state and
class (drawn as SVG; other diagram kinds show their source, labelled). A conversation starts with a slice of its
first message as its title; when a background helper model is set, that
model names it properly after the first turn (a rename of your own always
wins, and without a helper model nothing extra is billed). The Recap
button (or /recap) folds what happened in a chat — asks, tools, failures,
where it left off — from the chain itself, no model call. A daemon crash
leaves a redacted report on that device only (Doctor names the latest;
nothing is ever sent anywhere). Native delivery
of notifications/deep links/autostart and real-device behaviour are still
unverified. What is written but not yet wired, reachable but unproven, or
missing is listed row by row in `docs/manager/truth.md` — that file is the
single status list.

New here, with a laptop and a phone and no server? Start with the
[user guide](docs/guide/README.md): install, first run, pairing the two
devices, school networks and Tailscale, everyday use, backup and restore,
the privacy model, and troubleshooting — in the app's own screen names.

## What you see

No screenshots here; the screens, in words. First launch is one screen with
two choices — **create a chain** or **join one** with a code (typed or
scanned) — then a short setup guide (pick a model, add a second device,
send a first message). After that the app opens into the conversation: a
drawer of chats on one side (avatar initial, title, message count), the
transcript as grouped iMessage-style bubbles with tool cards, approvals and
diffs in the same flow, and the rounded composer pill at the bottom (slash menu, model and
effort pickers, attachments, dictation). Everything else is a screen, not a
command: Settings is searchable and holds Models & keys, Sync (devices,
invites as QR + code, revoke), Tailscale & school networks, Appearance,
Voice, Notifications, Backup, and About/Doctor; panels cover workspace
files, git, schedules, goals, skills and memory review, tools and hooks,
connections and integrations, jobs, audit, usage and checkpoints; branched
conversations nest in the drawer. The same screens, from the same UI codebase, on desktop
and phone — the phone layout folds the drawer and panels away instead of
dropping features. A crash lands on a recovery screen (reload, try again,
copy diagnostics), never a blank app.

The technical detail lives in:

- [CHANGELOG.md](CHANGELOG.md) — generated from commit subjects
  (`npm run changelog`); regenerate it before a release.
- [docs/api.md](docs/api.md) — the control port frame by frame (127 request
  kinds), read from the daemon code, plus the SDK's subset;
  `npm run check:docs` proves every frame/kind/event type is documented.
- [docs/protocol.md](docs/protocol.md) — the peer wire: 6 transport frames,
  38 chain event types, who may sync, and the chain-mediated tool relay.
- [docs/architecture.md](docs/architecture.md) — the layers and the diagram:
  shell, daemon, core loop, chain, peer links.
- [docs/a2a.md](docs/a2a.md) — why there is no agent-to-agent protocol here, and
  what covers the same need (webhooks, peer replication, read-only connectors).
- [docs/history/goals-progress.md](docs/history/goals-progress.md) — the old
  ledger, kept as history under a superseded banner; it is not current status.

Per-concept status against every mainstream harness was in
[docs/history/feature-groups.md](docs/history/feature-groups.md), also
superseded history; the current list is
[docs/manager/truth.md](docs/manager/truth.md): one row per claim, with the code or device proof behind it.

## What it is

- **One interface, and it is an app.** Roan is a desktop app for Windows, macOS and
  Linux, and a phone app for Android, built from one UI codebase. You open it like any
  other application.
- **A chain.** An append-only log of numbered events that every node keeps in full.
- **A peer network.** Nodes find each other directly over Tailscale. Nothing in the
  middle forwards or stores your session.

## What it is not

- Not a hosted service. There is no account to create and no server to trust.
- Not a remote control. Your phone isn't a window onto your PC; it runs the agent.
- Not a chat product. It exists to do work on your machines, for one person.

## Principles

**Everyone is equal.** No node owns a session. A session has an ID and exists on
every node; the only thing that is local is the turn, and only while it runs.

**The turn runs where you type.** Type on the phone and the phone calls the model.
There is no dispatch to a central brain.

**Tools are distributed, sessions are not.** The PC has your project folders, the
server has your containers, the phone has what it can do itself. A tool call
addressed to another node (`run_on_node`, an `@node:path` mention) becomes a
request to that node; an ordinary call still runs where the turn runs — full
per-call addressing is the design rule (AGENTS.md rule 5), not yet the whole
implementation.

**One writer per turn.** Only the node running the turn appends events, so the order
is unambiguous without anyone being in charge. Two nodes can't start a turn at the
same time; that's a lock, not ownership.

**Joining adopts the chain.** When you join a chain, its data becomes yours. Your
device doesn't push its local state into the chain; only creating a new chain seeds
it, once per person. Joining takes a one-time invite from Settings → Sync on a
device already in: it works once, expires after 15 minutes, can be revoked before
use, and is shown as a QR square and a code. Every device has its own secret;
revoking a device in Sync stops it syncing and kills its old credentials.

**Everything is synced.** Settings, keys, sign-ins, skills and memory are the
same on every device: connect a service or change a setting once and it holds
everywhere. Only the local `workspace/` folder, and anything outside `.Roan`,
belongs to one device; `secrets/` and `state/` are the syncing mechanism
itself (this device's identity/credentials and its copy of the chain), not
user state.

## Where Roan lives on a device

Two places, and they have nothing to do with each other.

**1. The app** is the program. It goes wherever that system keeps programs.
Nothing of yours is in it; an update replaces it completely.

**2. `.Roan`** is everything that is yours: settings, keys, conversations,
memory, skills, files. It is always in your home folder, on every system, and the
installer never touches it.

So Roan is not "installed in `.Roan`". The app is installed like any other app,
and `.Roan` is its data.

### 1. The app

| System | Where the app goes | You get it as |
|---|---|---|
| Windows | `C:\Program Files\Roan\` | `.msi` installer |
| macOS | `/Applications/Roan.app` | `.dmg`; the app offers to move itself there on first launch |
| Linux | `/usr` (the package manager owns it) | `.deb`, `.rpm`, or Arch pacman/AUR tarball |
| Android | the app's own private storage | `.apk` |

The app contains the window you see and the daemon that does the work. The app
starts the daemon as a sidecar; on desktop, closing the window stops it.

### 2. `.Roan`, your data

The same folder name on every system:

```
LINUX      /home/<user>/.Roan/
MACOS      /Users/<user>/.Roan/
WINDOWS    C:\Users\<user>\.Roan\
ANDROID    /data/data/dev.roan/files/.Roan/   (inside the app's private storage)
```

What is in it:

```
~/.Roan/
├── config.json          model, provider, key, every switch in Settings
├── providers.json       your saved providers
├── SOUL.md              who Roan is: tone and boundaries
├── IDENTITY.md          its name and voice
├── AGENTS.md            how it writes
├── USER.md              who you are
├── MEMORY.md            what it learned
├── cron.json            scheduled tasks
├── hooks.json           your hooks
├── github.json          built-in GitHub tools token
├── webhooks.json        outbound webhook address and secret
├── generate.json        image generation providers and key
├── web.json             web search/extract providers
├── memory/              memory notes
├── skills/              procedures that load only when relevant
├── mcp/                 connections and their sign-ins
├── imported/            conversations brought in from elsewhere
├── synced-workspace/    files that should be on every device; its AGENTS.md /
│                        CLAUDE.md and skills/ are the project's own instructions
├── workspace/           this device only: where Roan builds
├── state/               how syncing works: this device's copy of the chain (chain.db)
└── secrets/             how syncing works: identity, peer token, control credential
```

### What is synced

**Everything is synced.** Every setting, key, sign-in, token, permission, skill,
memory and conversation is the same on all your devices. Change something on
your phone and it is changed on your PC and your server.

Two things are not synced, and that is the whole list:

- **`workspace/`**, the local workspace. Roan clones, installs and builds here,
  and none of that should be copied to your phone.
- **Anything outside `.Roan`** (a project in `~/code`, your Documents). It
  belongs to that device.

`state/` and `secrets/` are how the syncing itself works: each device's own copy
of the chain (`state/chain.db`), and the identity and credentials that tell
your devices apart. Nothing you set or save is meant to live there, and you
never open them.

### The two workspaces

- **`workspace/`** is local. Roan works here: scratch files, a cloned repository,
  a build.
- **`synced-workspace/`** is shared. A file goes here only when it should be on
  every device.

They are siblings, so moving a file from one to the other is a move on one disk.
A file put in `synced-workspace/` appears on every device; taking it out removes
it there too.

Roan is told all of this at the start of every conversation, and to ask when it
is not clear where something belongs. It does not put work in `.Roan` itself:
that folder holds who it is.

More detail per file is in [docs/storage.md](docs/storage.md).

## Repository layout

```
src/types.ts       AgentEvent union, ChatMessage, Tool, ToolContext
src/tools.ts       read_file, write_file, list_dir, run_shell + path guard
src/provider.ts    OpenAI-compatible chat re-export (adapters in src/providers/)
src/agent.ts       the loop: model → tool → model, emits AgentEvent
src/daemon/main.ts the daemon the app starts (split across turns.ts,
                   requests.ts, replication.ts, peers.ts, relay.ts,
                   invites.ts, state.ts, context.ts, control.ts)
cli/roan.ts        headless client over the control port (not the product UI)
sdk/client.ts      typed control-port client
```

## First launch

You open the app, and the first screen offers two things: **create a chain**, or
**join one** with a code from a device that already has it.

Provider and model are picked in the app, from the live models.dev catalog
(with a bundled snapshot as the offline fallback); the app is the normal way
to configure them, not environment variables.

The daemon that keeps the chain in sync is started by the app. On Android it
runs in a foreground service; on desktop it stops when the window closes.

## Status

| Part | State |
|------|-------|
| Core loop, streaming, tools | **working** — `src/agent.ts`, `src/tools.ts` |
| The chain (events, storage, catch-up) | **working** — SQLite in `~/.Roan/state/`, replication over the peer port |
| Remote tools between nodes | **working** — `run_on_node` as delegated `tool_call`/`tool_result` chain events, re-checked on the executor; six delegable tools |
| Desktop app (msi/dmg/deb/rpm/pacman) | **working** — Tauri shell, daemon as a sidecar; CI and real-device proof for the current artifact set are not established yet, and real Windows/macOS launches are not proven |
| Phone app (apk) | **working** — daemon in the apk via `libnode`, foreground service; the start on a real phone is not proven yet |
| Distribution (binaries, npm) | **partial** — a release is six artifacts: MSI (Windows only, no NSIS exe), DMG (macOS), deb, rpm and Arch pacman/AUR tarball (Linux), and APK (Android), plus the signed `latest.json` updater feed (Linux entries: deb/rpm only); the `roan` CLI bin installs from a checkout or packed tarball (`cli/README.md`), but there is no npm registry package |

Old AppImage installs cannot update in-app to this format: manually
download and install the deb, rpm, or pacman/AUR package for your distro
instead. Your `.Roan` data is separate from the app and stays put.

What each part proves, and what is still open, is in
[docs/manager/truth.md](docs/manager/truth.md).

## Requirements for the full setup

- The app itself: the desktop build carries its daemon as a sidecar and the
  Android build carries it in-process (libnode), so an installed Roan does not
  ask you to install Node. Running from a checkout needs Node 24 or newer
  (the runtime floor in `package.json` `engines`; the Android build embeds
  libnode 24.20, which is what pins that floor). Building and CI use Node 26.
- Tailscale, so the nodes can reach each other anywhere without a relay you operate.
  The app guides the setup itself (**Settings → Tailscale & school networks**:
  detection, a live checklist, per-system steps, and the fallbacks when a
  school network blocks it); Tailscale stays a separate app with its own account.
- Nothing else: `synced-workspace` files travel as chain events between nodes.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) is the developer path: setup, the
gate every change runs, and how to run a checkout. [AGENTS.md](AGENTS.md)
is the rulebook behind it.

## License

MIT.

## Running it

The quickest way to a Roan you can open from a checkout is the web UI on one
machine: the daemon itself serves the built bundle and the control socket on
one port (`scripts/webui.mjs` is only a compatibility shim that prints the
URL). See [docs/app/webui.md](docs/app/webui.md).
