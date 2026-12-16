# Plan: one Roan, many doors, no center

> **Status note (2026-12-15):** this is the design document and its reasoning.
> Where a decision below was later reversed, the text now says so inline and
> names what shipped instead; the current status list is
> `docs/manager/truth.md`, and the binding rules are `AGENTS.md`. The reversed
> decisions are: keys *do* travel in the chain (rule 7), `synced-workspace`
> travels as chain events (no Syncthing, no git-synced folder), secrets are
> plain per-device files at `0600` (no age/keychain), the desktop daemon stops
> when the window closes (Android keeps a foreground service; desktop has an
> opt-in start-at-login), the phone does not borrow a model, and distribution
> is Tauri installers plus an APK (no bun compile, no Docker image, no npm
> package).

## What you asked for

One agent that doesn't live in one place. Your phone, your PC and your server sit
next to each other; none of them is the remote control of another. No central
service, no head agent, no middleman.

Short answer: **it works**, but only if you divide the right things. The
conversation history is the same everywhere; the hands are in different places.

Telegram is out. A bot is a remote by definition: some process has to sit
somewhere and forward messages into a session, and that is exactly the middle you
don't want.

---

## The chain

The chain is the unit, not the machine and not the session. You start Roan and get
one question: **new chain, or join one.**

- **New chain** creates an ID. You invite a second machine with a one-time
  invite — minted in the app, shown as a QR square and a code, valid for
  15 minutes, revocable before use, dead after one redemption — and it joins.
  The invite's hash and status are chain events, so every member can check
  expiry, revocation and single use; the secret itself never enters the
  chain, and no invite carries a chain-wide token. Each device holds its own
  secret (in `secrets/`) and registers only its hash; revoking a device is a
  chain event after which peers refuse its sync and its old credentials,
  and it can return only as a new device through a fresh invite.
- **Joining** means: that chain's data becomes yours — sessions, env, skills. Your
  device does not merge its local state in and does not push it up. Only creating a
  new chain seeds from local, and that happens once per person. Before joining
  replaces local state, it is parked aside so nothing is lost silently.

Everything the agent is lives in the chain: conversations, skills, MCP definitions,
tool settings. Not per session, not per machine — one whole that is the same
everywhere.

Roan is a service, not a command you start and stop. Every app onto the chain —
on your laptop, your server, your phone — shows the same thing. As shipped, the
desktop daemon is a sidecar the app starts and stops with the window (an opt-in
start-at-login switch exists); on Android a foreground service keeps the node
running with the app closed. A node that is off simply catches up when it
returns — sync does not require every window to stay open.

There is one interface, and it is an app you open: a real desktop application on
Windows, macOS and Linux, and a real app on Android.

---

## Why this works where a remote control doesn't

With a remote control the phone is a window onto the PC: if the PC is off, the phone
is useless. Not here.

- **PC off?** The phone starts anyway. Steps that need the PC fail with a message —
  not silently, and not the whole session.
- **Phone off?** The PC doesn't notice.
- **Both on?** You can continue the same conversation from either side, and the
  other sees it immediately.

The price: the phone must be able to call a model. As shipped it does so
itself: the provider, model and key travel in the chain's env (rule 7), so
every device that joined can answer on its own. There is no borrow-a-model
path from an online node.

---

## What can't be avoided

A project folder lives on one disk. You can't merge two versions of the same folder
the way you merge two lists — files overwrite each other.

So: a folder belongs to one node. The session knows which tools belong to which
node and asks there. If that node is offline, that one tool is offline — not the
session.

A project folder is not merged by the agent. What *is* shared is
`synced-workspace/`, whose files travel as chain events (content, with
conflict copies) — no git sync and no file synchroniser. A folder outside
that, on one disk, belongs to that node; the git panel reads and commits the
local workspace repository, it does not sync folders between machines.

---

## How sync works

Every event in the chain gets a number and a sender: your message, the model's
answer, the tool call, the output. That's all it is.

Two machines that find each other say "I have up to 412" and the other sends
everything after that. No database pointing at one side, no service that has to be
running.

**Two laptops, one chain, you type on the first.** The turn runs there — model,
tools. Every fragment that appears goes into the chain and straight to the second
one. It shows the same conversation, live. Turn the first one off and the second
continues with the same history. When the first comes back it catches up and is
level again.

So the message isn't sent to a machine. It's added to the chain, and every machine
in that chain has it. Only the turn is local, and only for the length of that turn.

One rule: **only the node running the turn writes events.** The others read and send
requests. That keeps the order unambiguous without anyone being the boss.

And one rule that follows from it: **two nodes may not start a turn at the same
time.** That's not ownership but a lock — the first to start has the turn, the second
waits or gets "busy". Without that lock you get two models answering over each other
and two tools overwriting the same file. The lock belongs to the turn: once it's
done, the next one can come from any machine.

Hostile input is a design case, not an afterthought: a peer, a provider or an
app window can send anything, and none of it may crash or wedge the daemon or
lose what is already durable. An event type a device does not know yet is
stored and forwarded verbatim (folds ignore it) so a newer device never
poison-pills an older one's sync; frames and catch-up batches are bounded by
bytes as well as count, and a frame the transport refuses is re-offered, never
silently skipped. A provider stream that ends without its terminator is a
named failure — a partial answer is not stored as final and a truncated tool
call does not run. The one exception is opt-in per provider: some
OpenAI-compatible servers never send `[DONE]` or a finish reason and simply
close the body, so "Lenient stream ending" (Models & keys, synced with the
provider account and copied into `config.json` for the provider in use)
accepts a clean end of body as completion for that provider only. Lenient
still refuses a dropped connection, a half-written tool call, lost answer
text in a malformed chunk, and a stream with no answer chunk at all; the
strict error names the setting. The same judgement applies to the
Anthropic (`message_stop`) and Google (`finishReason`) adapters. Clock skew beyond one turn TTL expires a lock instead of
wedging it, and a full disk rolls a batch back whole.

---

## What you build

Everything is in the app: starting, joining, inviting a machine, choosing a provider
and a model, approving a shell command.

**First launch** is one screen with two choices:

- **Create a chain** — makes the ID and the key, and this machine becomes the first
  node. Once per person, ever.
- **Join a chain** — asks for a code (typed or scanned), pulls that chain's data, and
  parks whatever was on this device.

After that the app remembers and opens straight into the conversation.

**The daemon exists but you never launch it.** The app starts it on open. On
desktop it stops when the window closes (start-at-login is an opt-in switch);
on Android a foreground service keeps it running. It is not a server in the
sense of a boss either way: a closed node catches up on return.

**Desktop and phone app.** Both are built from the same UI code and bundle it inside
the binary, so there is nothing to serve and nothing to open in a browser. The desktop
app starts its daemon as a sidecar and talks to it over a local socket; the phone app
carries the daemon in-process (libnode), so it works on its own when the rest is offline.
First launch creates or joins a chain with a code, after that it is just an app.

**One UI, so nothing to keep in step.** Because both apps are built from the same
frontend code, there is no second renderer to drift. What the machines share:

- the protocol types (one file, imported by everyone)
- the session state and the reducer
- the command grammar (`/new`, `/sessions`, `/model`, and the owner's own commands; there is no `/chain`)

---

## Settings, skills and keys

The agent is more than conversations and tools. What it knows — skills, MCP servers,
prompts, tool settings — and what it uses to reach the outside — API keys — has to be
right on every node. There is a split there you shouldn't ignore.

**Everything the owner sets travels in the chain — including the model key.**
Skills, MCP definitions, tool settings, config, provider keys and sign-ins are
the env: they travel as ordinary events, just like conversations. That
includes the built-in GitHub tools token (`github.json`), MCP sign-ins
(`mcp/tokens/`), the outbound webhook (`webhooks.json`), generation
providers (`generate.json`) and web providers (`web.json`) — all set on
Settings screens, never by hand-editing JSON, and legacy per-device
connector tokens under `secrets/connectors/` are migrated into the env at
boot (parked aside on join, so a joiner never pushes its own sign-ins up).
A project in the synced workspace carries its own instructions the same
way: `AGENTS.md` / `CLAUDE.md` files load into the system prompt nested
from the workspace root down to the working folder (outermost first,
capped, symlinks skipped), and a `skills/` folder at the workspace root
merges with the home skills, the home skill winning a name clash. They are the
same everywhere, versioned, and reversible, without a second sync mechanism.
That reverses the original split in this plan ("a key doesn't belong in the
chain"): a device that cannot call the model cannot run a turn, and a node
that cannot run a turn is a screen, not a peer (AGENTS.md rule 7). The cost is
stated plainly in `docs/security.md`: a chain copy is as sensitive as the
provider key in it.

That includes the small switches: appearance (theme, text size, accent),
notification choices and model favorites/recents are settings like any
other, changed on one device and changed on all of them.

What the agent learns about itself waits for the owner. A fact distilled
from a finished chat lands in the chain as a memory candidate — synced to
every device, remembered by none — until the owner approves it on the
Memory screen, edited if it is nearly right; a rejected wording is not
proposed again. A proposed skill is the same shape: provenance (the chat
it came from) on the card, edit-before-approve, and approving over an
existing skill of the same name is an explicit conflict with a diff,
never a silent overwrite. Skills export to a portable bundle file and
import through a checked plan — collisions named, scripts and hooks
flagged and accepted explicitly, support files never executable, and a
bundled `hooks.json` never becomes the real one.

What never travels is the syncing mechanism itself: `secrets/` holds this
device's identity, the peer token and the per-device control credential, and
`state/` holds this device's copy of the chain. Those are plain files
(`identity.json` and `control-token` at `0600`); the age-encrypted store with
an OS-keychain/Keystore key that this plan originally proposed was not built.
There is no `roan secrets` command; what a device holds is shown in the app.

Choose per service still applies to *execution*, not to key storage: an MCP
server over stdio is a process on one node, a tool addressed to a node runs
there, and a service call made by a tool happens on the node running it. The
credentials for it are already on that node, because they travelled.

---

## Folders on every machine

The agent has one home, and it's hidden: `~/.Roan/`. Inside it, what it **is** sits
next to where it **works**.

**The env always travels in the chain.** Config, skills, MCP definitions, its
identity: that's the agent itself, so it's identical everywhere. It doesn't go
through a file synchroniser but through the chain, as ordinary events — the same
mechanism as your conversations. One truth, no second system beside it.

What never enters the chain as user state:

- `workspace/` stays per machine: scratch work, caches, logs, running things.
- anything outside `~/.Roan`.

And the mechanism itself stays local: `secrets/` (identity, peer token,
control credential) and `state/` (this device's `chain.db`).

**The layout:**

```
~/.Roan/
├── config.json
├── AGENTS.md            how it behaves
├── SOUL.md              tone and boundaries
├── USER.md              who you are
├── MEMORY.md            what it remembers
├── memory/              daily notes
├── skills/              procedures that load only when relevant
├── mcp/
├── secrets/             per machine — identity, peer token, control credential
├── state/               per machine — chain.db, this device's copy of the chain
├── workspace/           per machine — scratch work, caches, logs
└── synced-workspace/    identical everywhere — files travel as chain events
```

Capital R everywhere — decided 2026-11-18, and the earlier lowercase argument
(case-insensitive filesystems would blur `.Roan` and `.roan`) lost to the brand:
the folder is a name, not just a path. One boot migrates a pre-capital `~/.roan`
into `~/.Roan` with a single rename, so no device loses its chain on upgrade.

The identity files sit in the root of `~/.Roan/` and not in the workspace, on
purpose: `AGENTS.md` and `MEMORY.md` are what the agent *is*, not what it works on.
They travel in the chain, like its skills. `workspace/` and `synced-workspace/` are
pure content, with exactly one boundary between them: what's in `workspace/` stays
here, what's in `synced-workspace/` is everywhere.

One rule keeps that folder small: **always true → `AGENTS.md`, sometimes true → a
skill.** There is no third category, so there is no `prompts/` folder.

Why hidden rather than visible: it's the Unix convention (like `~/.ssh` and
`~/.config`), it keeps your home folder clean, and the folder holds keys. On
Android it sits in the app's private storage, not shared storage, so other
apps cannot read it.

### Why not its own user

`/home/roan` as a separate Unix account sounds tidy but is the wrong trade. The agent
has to reach *your* files; with a second user you fight permissions from day one and
widen them until the isolation is gone anyway. You pay the price and don't get the
benefit.

It also has to be the same on four systems. Android has no second user, Windows and
macOS do it differently from Linux. The moment the paths differ you've lost the
consistency.

A separate account *is* right when the machine serves more people: then it runs as a
service account with the workspace in `/srv/roan` or `/home/roan/.Roan`. For a
machine that's only yours, `~/.Roan` is the normal place — like `~/.ssh` and
`~/.config`.

If you still want to limit what it can touch, do it with a sandbox (container or OS
sandbox) instead of a second user. Same paths, fewer rights.

### Paths per system

```
LINUX      /home/<user>/.Roan/
MACOS      /Users/<user>/.Roan/
WINDOWS    C:\Users\<user>\.Roan\
ANDROID    /data/data/dev.roan/files/.Roan/   (app-private storage)
```

On Windows the variable is `%USERPROFILE%`. Android has no home folder like
the other three, so the home lives inside the app's private storage; no
synchronisation tool needs to reach it, because sync is the chain itself.

### Rules you have to follow, or it breaks

- **Everything lowercase.** Windows and macOS are case-insensitive by default, Linux
  and Android are not. `Skills` and `skills` are one file on one machine and two on
  the others.
- **No `: * ? " < > |` in names, no `CON`, `NUL`, `AUX`.** Windows refuses them,
  Linux creates them happily, and then you can't open the file there.
- **No symlinks in the synced workspace.** Files travel as content events; a
  symlink has no content of its own to carry.
- **No permissions that matter.** Android has no executable bit, so never make
  something runnable via `chmod`.
- **No SQLite, no live databases in `synced-workspace`.** Files travel as
  whole-content events, so a database would be copied mid-write and arrive
  broken. Sessions travel through the chain, not through the folder; the
  chain database itself is `state/chain.db`, per device.
- **No keys in `synced-workspace`.** Model/provider keys live in the env
  (`config.json`, `providers.json`) and travel in the chain on purpose;
  per-device credentials live in `secrets/` and never travel.

### What syncs the workspace

The chain does. `synced-workspace/` is scanned on a timer; a changed file
becomes a `workspace` event carrying its content (large files as `blob`
chunks), an arriving one is written to disk, a delete propagates only to a
copy nobody touched since, and two nodes writing the same path both keep
their version — the loser lands next to it as `<name>.conflict-<node>-<seq>`.

This replaced the original Syncthing proposal in this plan (peer-to-peer, no
cloud, conflict copies — the same virtues, but a second system to install,
pair and keep alive on every device, including a phone where the official
app was retired). One mechanism, already authenticated by the chain token,
was worth more than a best-of-breed file synchroniser. Git was and is not
the answer for this folder either: it is text-and-commit shaped, and the
owner should not have to commit to move a file to their phone.

---

## Phases

**F0 — done.** Core, tools, streaming.

**F1 — the chain.** Start with a choice: new chain or join with a code. Numbered
events with a sender, storage, catch-up protocol ("I have up to N"), and a daemon
the app starts. `~/.Roan` travels in the same chain, except `workspace/`,
anything outside it, and the local mechanism (`secrets/`, `state/`). After this
your phone and your PC are in the same chain and see the same conversation.

**F2 — remote tools.** A tool call that can't run locally becomes a request to the
node that does have it, with the result back in the same turn. An offline node means a
clear error on that step, not on the session.

**F3 — desktop app.** Tauri shell that bundles the UI, starts the daemon as a
sidecar, talks to it over a local socket, and pairs once per device. Opened
from the dock or launcher, not a browser window.

**F4 — phone app with its own loop.** The Android app runs the agent itself. This is
the phase where your phone becomes a real node instead of a window.

**F5 — distribution.** A Tauri release workflow publishing six artifacts
per version — Windows `.msi` only, macOS arm64 `.dmg`, Linux `.deb`, `.rpm`
and Arch pacman/AUR tarball, Android `.apk`. (Historical note: the published
v0.1.9 carried four assets, including a Linux AppImage; AppImage is removed,
and old AppImage installs must manually download and install a deb/rpm/pacman
package — there is no in-app update from AppImage.) The bun-compile /
`npm i -g` / Docker proposals in the original plan were not built; there is
no npm package and no Docker image.

---

## Choices I'd make now

**Every machine runs the agent, not just the UI.** Otherwise the phone is a remote
again and you're back where you started.

**No central service.** The nodes are equal. What you share is the chain, not a
server that owns everything.

**Tailscale as the network.** You already have it, end-to-end encrypted, works
anywhere. Building your own NAT traversal is weeks of work for something you already
own. The app detects the tailnet state itself (installed, signed in, peers
visible — every failure a named state) and guides the setup in-app, including
the honest fallbacks when a school network blocks it: same LAN, phone hotspot,
sync through another of your own devices, or wait-and-sync. There is no hosted
relay to fall back to, and the screen says so.

**WebSocket, not REST with polling.** Live output and approvals need two directions.

**The chain on every node.** Offline keeps working, and no third party holds your
conversations.

**No Telegram.** A bot is a remote and therefore a middle.

**Approvals from day one.** `run_shell` over a network is arbitrary code execution.
Policy per node: automatic or ask. On "ask" the first answer from a node in the chain
wins; if nothing is connected, the default applies (deny).

---

## What this costs

The original estimate (a weekend per phase) is kept as history; all five
phases exist in some form today, and what remains open is listed in
`docs/manager/truth.md`, not estimated here.

---

## Open questions for you

1. ~~**Does the phone get its own model key, or borrow one from a node that's online?**~~
   Answered: the key travels in the chain env, so the phone has it and calls
   the provider itself. No borrow path exists.
2. **What does a node need to know about the other?** Only "which tools do you have",
   or also "which projects are there" — the latter means announcing folder names.
3. **When the only machine with the project is offline: hard fail on that step, or
   carry on with the tools that are available?** Carrying on is friendlier, failing
   hard is more predictable.
4. **Approvals: a tap for every shell command, or only for writes outside the
   workspace?**
5. **Which keys may live on your phone?** Answered by rule 7/9 as shipped:
   model/provider keys and connection sign-ins travel, so they live on every
   device including the phone. Per-device credentials (identity, peer token,
   control credential) never travel.

## UI + packaging round (2026-12-15)

- Conversation surface is iMessage-shaped (grouped bubbles, timestamps,
  typing indicator, device-only tapbacks until the chain carries
  reactions, rounded composer pill, messages-list drawer) over the same
  screens/features.
- Theme system is Catppuccin only: Latte/Frappé/Macchiato/Mocha × all 14
  accents, default Mocha + pink, synced Appearance picker with live
  preview, old theme/accent settings migrate.
- Releases: Windows MSI only (no NSIS exe); macOS dmg + `.app.tar.gz`
  updater artifact; Linux deb + rpm + Arch pacman/AUR PKGBUILD tarball
  only (Tauri CLI 2.13+); Android APK — six artifacts in all.
  `latest.json` carries MSI, macOS, deb and rpm entries (Linux: deb/rpm
  only; the bare `linux-x86_64` entry is removed, so old AppImage installs
  must manually download and install a deb/rpm/pacman package, with no
  in-app update from AppImage); Arch and Android update by downloading the new
  package from the GitHub release, which the in-app check does for the
  detected install format.
- macOS is a DMG `.app` only (no `.pkg`). The Tauri bundler always
  adds an Applications symlink to the DMG layout, so it is positioned
  off-window; the real install step is LetsMove-style self-install:
  first launch from the DMG/Downloads/translocated path offers to move
  to `/Applications` (fallback `~/Applications`), relaunches there and
  cleans up. Installed/dev builds never move.

## Muse-like system (2026-12-16)

Owner direction: Roan has the same product system as Muse — four
sections only (Chat / Ideas / Goals / Library; bottom nav on phone,
shelf on desktop), left shelf as chat list with one main chat plus
side chats per topic, Muse-layout chat surface in Catppuccin
(Mocha + pink default), head chat talks while tasks auto-delegate to
background subagents, durable Kanban-like board, scheduled/proactive
work, inline approval cards. Center-less peer sync remains the
difference: no cloud center, every device holds the chain, laptop +
phone is a complete setup.

Density is part of the spec: compact Muse-like scale at device
scale, phone-first proportions matching mockup v2, small send button,
no oversized elements. The current scaled-up UI is a known defect
(owner-reported 2026-12-16) for the UI build round to fix and prove
with screenshots before install.

Full specification and honest exists/partial/missing list:
`docs/app/muse-like-system.md`. Status rows: `docs/manager/truth.md`.
