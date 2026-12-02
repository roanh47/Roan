# To do

One list, per version. A tick means it works and it is proven: on a real
machine, or by a test that walks the whole route. What a version does not
reach moves to the next one; there is no second list.

The feature-by-feature status is in `docs/feature-parity.md`. What is open
there comes back here, per version.

## 0.1.2 — the wiring pass

Every module that existed with no caller now has a door. Shipped while 0.1.1's
soak is still to run; all of it is inside the 0.1.1 builds.

- [x] **The agent's hands.** `edit_file`, `glob`, `grep`, `read_many`,
      `outline`, `tree`, `stat`, `hash`, `move_path`, `mkdir`, `delete_path`
      are registered tools through the same workspace policy; `run_shell`
      uses the hardened executor and `ROAN_SANDBOX=1` wraps it in the detected
      sandbox (argv mode, so sandbox arguments are never shell-parsed).
- [x] **Conversations.** Streaming answers into the transcript, archive/delete
      and temporary chats in the drawer, message queueing with a visible strip,
      `/btw` side questions (own session, never in the drawer or next prompt),
      and `ask_user` — a question the turn waits on.
- [x] **Sessions tell the truth.** Every turn event carries its session id;
      assistant/error/tool events no longer rely on the fold guessing the
      newest conversation (found live with `/btw`).
- [x] **Integrations.** research, image generation, chart (markdown table),
      signed webhooks, GitHub issues/file (read-only), device control
      (allowlisted read-only commands with a chain-event grant), doctor on
      About, git status/diff/log plus a Git page that commits, import that
      writes, MCP auto-discovery in the env roots.
- [x] **Safety and settings.** The owner's `policy.json` is enforced in the
      guard; the model key travels with the config (rule 7); policy/webhooks/
      generate/github settings travel (rule 9); dark/light/system theme is a
      synced setting; command palette and shortcuts.
- [x] **Sync.** One home `~/.Roan`, stable join identity, coalesced peer links,
      per-link head/lag/last-seen, one-tap self-test (second hello confirms),
      cross-chain refusal, 3-node chaos in CI, and the whole thing proven on a
      real Android emulator join + turn.
- [x] **Soak on the Android emulator (release code path, signed APK).** A
      scratch daemon on its own chain, a fresh release-signed x86 build joined
      through the real onboarding screen, then 12 rounds of one-tap sync
      self-tests with two 10-second network drops and two force-stop/relaunch
      cycles: every round confirmed, heads converged each time, same node id
      throughout, no duplicate devices. The run before the fix is what found
      the restarted-device bug (peer routes were process-only); see
      `local/evidence/soak-3-final-0.1.1.log`.
- [x] **Cut 0.1.1.** CI green on main (`2b8cf8f`), tag `v0.1.1` published the
      four release assets; the published APK is `versionCode 1001`,
      `versionName 0.1.1`, signed with the pinned certificate
      (`d3bc8758…`), so it installs over 0.1.0 in place.
      https://github.com/roanh47/Roan/releases/tag/v0.1.1
- **Deferred tools: deliberately not deferred.** `src/tools/deferred.ts` stays
  the mechanism for MCP-heavy installations (lazy schema resolution); with
  today's tool count every tool is visible and `tool_search` covers discovery,
  so nothing is hidden behind it yet. Recorded so it is a decision, not an
  unknown gap.
- [ ] **Real-phone confirmation (recommended, not a release blocker).** Install
      the published APK over the existing app, join, Test sync, force-close and
      relaunch: it should reconnect on its own. The emulator soak covers the
      same code path; the real phone adds real radios and a real tailnet.

## 0.1.2 — the notification bar

A patch release for one real-phone bug, plus the version bump that lets it
install over 0.1.1.

- [x] **The notification bar sat on top of the app on Android 15.** `targetSdk 37`
      forces edge-to-edge (`fitsSystemWindows` is ignored there), so the header
      was drawn under the clock; the `enableEdgeToEdge` call added with the
      keyboard fix made it visible on every version. Fixed natively: the view
      that *holds* the webview receives the system-bar insets as padding, so
      Android lays the app out between the notification bar and the navigation
      bar — nothing is computed in HTML. The keyboard keeps its own inset path.
      Reproduced and fixed on the Android 14 emulator with a release build;
      evidence in `local/evidence/android-insets-*.png`. versionCode 1002 so it
      installs over 0.1.1.
- [x] **Two spacings at the top and bottom.** 0.1.2 applied the system-bar
      insets natively *and* the stylesheet still added
      `env(safe-area-inset-*)`, so the status bar and the navigation bar each
      got two gaps. The page now adds no safe-area padding at all — the native
      container is the single source of that space — and only the keyboard
      inset is written by the shell. Verified on the Android 14 emulator
      (`local/evidence/android-single-spacing-chat.png`).
- [ ] **The Plan chip is not aligned with the message input.** In the composer
      row the Plan control sits at a different vertical centre than the text
      field; it should share one centre line with attach, input, mic and send,
      at every height the composer can take.
- [ ] **No thinking-level control in the composer.** `effort` (low/normal/high)
      exists in Settings → Model roles and travels with the config, but the
      place the owner writes a message offers no way to change it. Add an
      inline control next to the model pill (or in the composer actions) that
      shows the current level and sends the existing `effort` frame, so a
      question can be asked cheap or deep without opening Settings.
- [ ] **Real-phone confirmation.** Install 0.1.2 over 0.1.1: the header must
      sit below the clock and the composer above the keyboard. The emulator
      reproduces the layout; the owner's phone is the proof.
- [ ] **The colour behind the status bar is not the app's colour.** Seen on the
      owner's phone after the 0.1.2 inset fix: the strip behind the clock is a
      different shade from the app. Why: since 0.1.2 the webview is padded by
      the system-bar insets, so the page begins *under* the bar and nothing in
      the page paints that strip any more. What shows there is the Activity
      window's own background — the `windowBackground` of
      `Theme.Material3.DayNight.NoActionBar` (a Material day/night surface),
      which is not the web UI's `--bg` (#0e1013). It cannot be fixed by
      `android:statusBarColor`: that attribute is deprecated in API 35 and
      ignored once edge-to-edge is enforced, which `targetSdk 37` does on
      Android 15. The system can also apply its own contrast scrim for the
      icons. Fix (deliberately not now): paint the window background in the
      app's background and switch it with the synced theme setting for
      light/dark, or draw that strip explicitly behind the webview, keeping
      the status-icon contrast in step. Deferred by the owner on 2026-12-02.

## 0.1.1 — sync that works

A patch release, feature-frozen: two devices on one chain converge and the app
says so; if they cannot, it says why. Nothing new is added here.

- [x] **A join is idempotent and keeps the device's identity.** `join_chain`
      used to mint a new node id on every call (`createIdentity` then overwrite),
      so a second tap or a restart mid-sync made the phone a new device each
      time. It now reuses an existing identity, refuses to overwrite one from
      another chain, and writes `secrets/identity.json` atomically (temp +
      rename). `src/daemon/identity.test.ts`, two-daemon join test.
- [x] **The invite says how far the chain is.** A join code carries the
      inviter's head; `state` carries the target and whether this device reached
      it; the Sync page shows "up to date at #n" or "syncing #n of #m". No more
      empty chain pretending to be synced.
- [x] **The integration suite runs in CI.** `tests/integration/` was never part
      of `npm test` (it drives source, not `dist/`), and `two-daemons` had gone
      stale: it seeded into the wrong database path and expected one event where
      create already writes several. Rewritten and wired into CI, together with
      a new chaos test: a link cut mid-backfill (sessions closed, sockets
      terminated, no close frame) must catch up on the next link, including two
      drops in a row.
- [ ] **One link per peer.** The log shows two simultaneous connections from the
      same remote node id (both invite routes dialed). Coalesce by node id: the
      newer link replaces the older, the duplicate stops reconnecting.
- [ ] **Per-node head, lag and last-seen on the Sync page, plus a one-tap
      self-test** that appends a probe and waits for every node. This is how a
      bug report becomes a screen instead of a conversation.
- [ ] **The phone survives.** Durable timestamped log on the device, the log tail
      carried into the chain on start, and one libnode init (the 0.0.29 crash):
      the server saw joins at `seq 0` followed by 1006 twice from two different
      node ids, which matches a daemon restarting, not a network fault.
- [ ] **Decide hard-conflict semantics.** Two nodes writing the same seq keep
      both events but in a different order on each side; the session stops as
      "conflicted". Freeze-and-report or deterministic merge — decide, then make
      `tests/integration/sync-two-nodes.test.ts` prove it. It is skipped with
      that reason today.
- [ ] **Soak server + phone for 24h, then cut 0.1.1.** The release gate is the
      self-test green on both real devices and the integration suite green.

## Bug list

Bugs the owner found, kept here until they are fixed and proven.

- [x] **The composer hides under the keyboard on Android.** Fixed and proven on
      the Android 14 emulator: the shell passes the IME inset over as
      `--keyboard-inset`, the footer adds it to its padding, and the answer
      scrolls into view when the keyboard opens. Closing the keyboard restores
      the layout. (Real phone still to confirm.) When the soft
      keyboard opens, the input bar (and its Send button) should sit directly
      above it, like WhatsApp and every other app; today the page does not move
      and the keyboard covers the composer. Seen on the emulator (Android 14,
      release-code path) on 2026-12-02.
      Fix with the platform's inset, not a guess: the web UI listens to
      `window.visualViewport` resize/scroll and writes a `--keyboard-inset`
      custom property, and the footer adds it to its bottom padding while the
      transcript keeps its scroll position. The Android shell must keep the
      webview edge-to-edge and pass the IME inset (`WindowInsets.ime`); it must
      not just resize the whole page under a fixed element.
      Done when: tapping the composer brings the keyboard up, the bar and the
      Send button stay visible above it, the conversation does not jump, and
      closing the keyboard restores the layout no matter how far the page was
      scrolled.

## 0.1.0

- [ ] **Two workspaces, used the way they are meant.** `workspace/` is local:
      Roan builds there. `synced-workspace/` is for a file that should be on
      every device. The home itself (`SOUL.md` and the rest) is not a place
      to put work. Built, not proven: Roan is told all of this in every
      conversation, with the real paths, and to ask when it is unclear
      (`src/context/places.ts`). Still to do:
      - Turns, commands, hooks and Mini Roans still start in
        `synced-workspace/`, so a path without a folder lands there. Decide
        whether they should start in `workspace/`; the file explorer and the
        file picker in the composer show the synced folder and have to keep
        working.
      - The home is protected by instruction only. Make the file tools and
        the shell guard refuse to write the home's own files.
      - On Windows the leading dot does not hide `.Roan`; set the hidden flag
        when the folder is created.

- [ ] **`secrets/` holds one thing, and then goes away.** Everything is
      synced. The only per-device fact is the id that tells devices apart.
      Check what else `src/daemon/identity.ts` and the connectors still write
      into `secrets/`, move anything that is a key or a token to where the
      chain carries it, and move the id into `state/` so there is one folder
      of plumbing and no folder called secrets.
- [ ] **The APK is a release build: prove it on a phone.** Both workflows now
      build a release APK and sign it with the release key
      (`tauri android build --apk`, no `--debug`). A release build shrinks and
      renames code, and the daemon is started by native code that finds
      `RoanNode` by name, so a keep rule for `dev.roan.**` and for native
      methods is written to `roan-keep.pro` before the build. Not proven: the
      app has to be installed and opened on a phone. If it crashes at start,
      the keep rule is the first place to look.

- [ ] **Built on 2026-11-28, none of it proven.** Written without being run;
      each needs CI green and a check on a device before it counts.
      - The loop: old tool output cleared past a budget
        (`src/context/tool-clearing.ts`); a busy provider retried with a
        growing wait (`src/agent.ts`); the older part of a long conversation
        summarised in steps of twenty with a plain fallback
        (`src/context/condense.ts`); the system prompt of a conversation held
        still; tools that cannot work on a device not offered.
      - Pages: Skills with use counts (`src/skills/usage.ts`), Memory, Usage,
        Logs, Mini Roans, Connections, Computer use, Model roles, Commands,
        Background jobs.
      - Mini Roans in the background, up to four at once, visible and
        stoppable (`src/daemon/mini-registry.ts`).
      - Memory edits and forgetting as chain events (`src/memory/distil.ts`).
      Still open from the same list: browser sign-in for connections,
      reasoning sent back to providers that expect it, a model and an
      approval mode per conversation, temporary chats, a Plugins page, an
      archive view, the agent's task list as chain state, computer use on
      another device of the chain.

- [x] **Remove all Dutch: code and comments first, then docs.** Everything in
      this repository is English: identifiers, comments, test names, strings,
      log lines, prompts and every document. The one exception is the
      writing-style skill, which has an upstream and is not touched.

- [ ] **Prove the 0.1.0 work on a device.** Built and CI-checked only, never
      run on a real machine: the tool guard (risky shell lines ask), slash
      commands, the Thought block and effort picker, skill proposals,
      `memory_search` / `todo`, and the "Access outside the app" switch.
- [ ] **Tell the app from a browser on the same device.** The access switch
      closes the tailnet, but the app's own window and a local browser are
      both loopback. Closing the local browser too needs a per-device token
      the Tauri and Android shells hand to the UI.
- [ ] **Skill curator.** Count how often each skill is used, show unused and
      recently changed ones, and give an approved proposal an undo.
- [ ] **The UI gets better.** Same style, better app: it has to feel
      finished on a phone, a tablet and a desktop. Go screen by screen (chat,
      composer, drawer, settings pages, sheets, approval and skill cards) and
      fix spacing, alignment, touch targets, empty and loading states, and
      anything that jumps or overlaps. The new 0.1.0 pieces (slash menu,
      Thought block, skill proposals, access card, effort picker) were written
      without ever being seen on a screen and need this first.
- [ ] **Roan is its own harness.** Built, not proven: every turn runs on
      Roan's own loop (`src/agent.ts`) and nothing else. Still to do: prove a
      full turn on each device.
- [ ] **Everything has a screen.** The rule: a feature is set and seen in the
      app; the slash menu is only a shortcut to a screen or to your own
      commands. Built, not proven: Settings → Model roles (effort, fallback,
      helper models), Settings → Commands, Settings → Background jobs,
      Settings → Sync → Access outside the app, and the skill card above the
      composer. Still without a screen: the task list the agent keeps
      (`todo`), a running Mini Roan, hooks, the fallback and helper models
      inside the model sheet itself, and full-disk access.
- [ ] **Auxiliary models.** Built, not proven: three helper slots on Settings
      → Model roles (`src/daemon/auxiliary.ts`). Vision looks at an attached
      image and describes it for a main model that cannot see; Background
      does the memory distilling; Mini Roan is the model a delegated task
      runs on. Each may sit on another saved provider, and an empty slot means
      the main model does the job. Still to do: slots for compaction, titles
      and web extraction once those use a model; a model picker instead of a
      typed id; and picking the vision model automatically when the catalog
      says the main one is text-only.
- [ ] **Background processes.** Built, not proven: the `process` tool starts
      a job, lists jobs, reads output and stops one, the next turn is told
      which jobs ended (`src/tools/processes.ts`), and Settings → Background
      jobs shows and stops them. Still to do: a notification when a job ends,
      and a PTY shell.
- [ ] **Fallback model.** Built, not proven: a second model of the same
      provider, set on Settings → Model roles; a failed request is retried on
      it once (`src/agent.ts`). Still to do: a fallback on another provider.
- [ ] **`AGENTS.md` in `~/.Roan` gets another name.** `AGENTS.md` is a file
      for a project, like the one in this repo. The one in the home holds how
      Roan writes (`SOUL.md` holds who it is) and is the `rules` block of the
      prompt. Rename it (for example `RULES.md`) in `src/daemon/bootstrap.ts`,
      `src/env/types.ts` and the prompt builder, and move an existing file
      over once, the way the lowercase home was migrated.
- [ ] **Connections.** Top priority. Built, not proven: Settings →
      Connections adds a service by its MCP address, signs in with a token
      that travels with the config so every device is signed in
      (`mcp/tokens/`, `src/daemon/connection-tokens.ts`), shows whether it is connected and
      how many tools it brought, and signs out or removes it. Four services
      are offered by name. Still to do: sign-in in the browser (OAuth), which
      most services need (mail, calendar, notes); checking the four suggested
      addresses against the real services; and turning a connection off
      without removing it from this page.
- [ ] **Computer use.** Top priority. Built, not proven: the `computer` tool
      looks at the screen (a model that can see describes it with pixel
      positions), then moves, clicks, types and presses keys
      (`src/computer/tool.ts`), and Settings → Computer use allows it for one
      chat for 5, 10 or 30 minutes with a Stop button. Drivers for Linux
      (`ydotool` / `xdotool`), Windows (PowerShell, nothing to install) and
      macOS (`screencapture` and `osascript`, needs Screen Recording and
      Accessibility permission). The Windows and macOS drivers have never
      touched a real screen. Still to do: prove each on its platform; the
      primary screen only, so more monitors; controlling another device of
      the chain from this one; a
      visible "Roan is controlling this device" bar with Stop in the chat;
      scroll, drag and double-click; and sending the screenshot itself to a
      main model that can see, instead of a description.
- [ ] **Reasoning for Google, and live.** The Thought block covers
      OpenAI-compatible providers and Anthropic and appears when the turn
      ends. Add Google's thought parts and stream it while the model thinks.
- [ ] **Tool guard on relayed calls.** Built, not proven: a risky shell line
      sent with `run_on_node` asks on the device where the turn runs. Still to
      do: the executing device trusts the chain and checks nothing itself.
- [ ] **Policy file.** An owner-editable file that says which tool may do
      what; `decide()` in `src/tools/policy.ts` still has no caller.
- [ ] **Per-conversation model.** `model_set` writes one model for the whole
      device; the model belongs to the conversation.
- [ ] **Finish the small screens.** Edit a sent message (branch from a
      checkpoint), an archived-conversations view, a session cost total, and
      the doctor behind a settings button (`src/daemon/health.ts`,
      `diagnostics.ts`).
- [ ] **Everything is synced: check all of it.** The rule is rule 9 in
      `AGENTS.md`: everything in `~/.Roan` is synced except `workspace/`.
      Built, not proven: settings, keys, helper and fallback models,
      connection sign-ins, the access switch and computer use permissions all
      travel, and a device reloads its settings when a change arrives. Still
      to do: the task list the agent keeps is in memory only and has to
      become chain state; go through every module and move anything that
      still writes outside the synced part of the home; and rewrite
      `docs/security.md` and `PLAN.md`, which still say keys do not travel.
- [ ] **Auth on the control socket.** `/ws` is guarded by address only. The
      same per-device token that tells the app from a local browser fixes it.
- [ ] **Docs match the code.** About a dozen files in `docs/` contradict the
      code or each other (`architecture.md`, `gui.md`, `install.md`,
      `mobile.md`, `packaging.md`, `release.md`, `run-it-locally.md`,
      `testing.md`, `chain.md`, `protocol.md`, `storage.md`, `updates.md`),
      and `WORK-PARALLEL.md` lists finished work as open.
- [ ] **Subagents are Mini Roans.** Built, not proven: `delegate` starts a
      Mini Roan on Roan's own loop with the same prompt, memory, skills and
      guarded tools, in its own context, and only its summary comes back
      (`src/daemon/mini.ts`). Still to do: show a running Mini Roan in the
      app, and let several run side by side.
- [ ] **Fix the update button.** About → Check for updates does not do its
      job. First find out what fails (the check, the download or the install,
      and on which platform), then fix it and prove it on a real device.
      Route: `UpdateCard`, `update_check` / `update_download`,
      `src/packaging/update-flow.ts`.

## 0.0.25 — now

- [x] **Everything on one port (6769).** The daemon serves the UI, `/ws` (control)
      and `/peer` (sync) from one listener; 7411, 7412, 7413 and the separate
      `webui.mjs` process are gone. `/peer` requires the chain token, `/ws`
      refuses non-loopback unless `ROAN_ALLOW_REMOTE_CONTROL=1`, and the invite
      carries only host + port. `src/daemon/control-http.ts`,
      `control-port.test.ts`; 1478 root tests green, live smoke on `/healthz`,
      `/`, `/assets`, `/log`.
- [x] **The app dials that one port too.** `web/src/socket.ts` and `App.tsx`
      use 6769 and fetch the log same-origin (`/log`); `RoanNode.kt` sets
      `ROAN_CONTROL_PORT=6769` and its own 7413 log server is removed.
- [x] **MSI instead of EXE.** CI builds `--bundles msi` and publishes only
      `Roan-<version>-x64.msi`; the updater matches `*.msi` and the plan says
      `msiexec /i /qn`. Workflow, `pickAsset` and the plan notes are updated;
      1478 root · 116 `tests/` · 126 web green.
- [x] **Fixed Android certificate.** Every apk is re-signed with `d3bc8758…`
      and CI fails on a different fingerprint
      (`signing/android-cert-sha256.txt`). Proven on the published 0.0.24.
- [ ] **Prove one port live.** Start the app on the emulator and on the
      phone, hold a conversation and sync over 6769. The server side is proven,
      the clients are not yet.
- [ ] **Windows and macOS certificate.** An MSI and a dmg are unsigned, so the
      OS cannot see that two releases come from the same maker. Requires a
      code-signing certificate (Windows) and an Apple Developer ID (macOS).

## 0.0.29

- [ ] **Thoughts visible and collapsible.** The dock now only says that it is
      thinking. The reasoning itself has to be captured (the provider's
      reasoning deltas, not the visible text), kept in the turn as a separate
      `reasoning` part and shown in the transcript as a collapsible "Thought"
      block — collapsed by default, clickable open, and never sent along as a
      normal answer. Also for providers that do not supply it: then there is no
      block, no empty block.
      Built (`src/daemon/thought.ts`, `reasoning` event, "Thought" block in
      `Transcript.tsx`) for OpenAI-compatible providers and Anthropic; not yet
      for Google and not yet proven on a device, so no tick.
- [ ] **Do not initialize libnode twice.** The phone's log shows
      `Assertion failed: !init_called.exchange(true)` and
      `pthread_mutex_lock called on a destroyed mutex`: the Node runtime starts
      twice in the same process and the app then crashes. The service must
      either start once, or restart the whole process — never a second runtime
      in the same process.

## 0.0.28 (carried over)

- [ ] **Bundle libnode per ABI** (or split per ABI): the universal apk has
      only arm64 libnode, so on an x86_64 emulator no daemon starts
      (`no libnode in this apk`).
- [ ] **Wrapper starts and restarts its daemon** and shows the log on failure —
      the banner reports it now, but the restart is still manual.
- [ ] **Real responsiveness** for pc/tablet/phone as a whole (the rail has a
      breakpoint now; the rest of the layout does not yet).
- [ ] **Admin setting in the app** on top of `src/sudo/install.ts` (the command
      exists; the screen does not yet).

## 0.0.26

- [ ] **Edit your own message** — the handler exists; the emulator proof
      (tap bubble → composer fills → edited and sent) is still missing.
- [ ] **Temporary chats** that publish nothing and do not stay in the history.
- [ ] **Share a conversation** as a read-only link; the export exists, the link
      does not.
- [ ] **API key outside the chain.** `settings_save` writes `apiKey` into
      `config.json`, which sits in the env snapshot. Packaging redacts it now,
      but the key belongs in `secrets/` and not in a file that travels.
- [ ] **Finish the proof round:** the seven feature screenshots and a blob above
      512 kB that comes back through adb.
- [ ] **Leaner apk.** Now 162 MB universal debug; release + ABI split, aiming
      for 40–60 MB.
- [ ] **Prove discovery and sync with two machines online**, including tests
      for env, relay and workspace sync between two daemons.
- [ ] **Old error lines** out of the transcript as soon as a turn succeeds again.
- [ ] **Writing-style skill upstream** — the skill is not a file in the repo
      while the rest are.

## 0.0.27

- [x] **Composer text exactly centered.** The line in the input field sits too
      low now; text and placeholder have to be vertically centered, also with a
      multi-line message.
- [x] **Room for the status bar comes from Android, not from the HTML.** The
      HTML is identical on every build; the shell supplies the insets (or the
      webview is not edge-to-edge) and the CSS only uses them. No own
      `padding-top` anymore.
- [x] **Sidebar can stay expanded on large screens**, like other AI apps: a
      fixed, collapsed rail on narrow, an open sidebar on wide, with a button
      to switch.
- [x] **"Connecting to daemon" goes away.** The wrapper starts its daemon and
      keeps it up; if it drops anyway, a popup appears at the top with the
      reason and a restart button — no waiting text in the chat.
- [x] **New chat works.** First turn, empty state and the rail must all show
      the new conversation as active right away.
- [x] **Every device can remove other devices from the chain.** A
      `node_remove` event with a tombstone; the removed device disappears from
      the list and comes back as soon as it reconnects (and sees the chain
      again).
- [x] **Workspace as a real file explorer.** `workspace/` and
      `workspace/synced/` visible, each node's own folders, with sync status
      per file (synced / local / conflict / pending).
- [x] **Roan can reach everything on every machine.** No artificial limit on
      paths outside the workspace for the owner; what the agent reads, it reads
      with the daemon's permissions.
- [x] **Admin/sudo per node as a setting**, preferably via a command that sets
      the rules (`/etc/sudoers.d` or polkit) instead of asking for a password
      in the app. Without that setting the daemon refuses elevated work with an
      honest message.
- [ ] **Make the UI responsive** — one layout that is right on pc, tablet and
      phone. Today there is one width assumption: narrow gives a top bar that
      does not belong there, wide leaves the same bar in place. Done when pc,
      tablet and phone each get their own size without an element falling off
      screen.
- [ ] **No own status bar space.** The app may not imitate Android's status bar
      with its own padding: the system insets determine that space
      (`WindowInsets` / safe-area). Now the UI reserves a strip itself, and
      because of that the desktop also looks like a phone with a bar above it.
- [ ] **Find MCP servers automatically** in the usual config folders (#10).
- [ ] **Update base knowledge from one place** (#18).
- [ ] **Read without API keys** — anonymous sources only (#17).
- [ ] **Relay** for a chain in which not every device sees every device.
- [ ] **App icon** really from the profile photo instead of the generated set.
- [ ] **Update feed as a separate release** — the updater reads the GitHub API
      now; check whether a `latest.json` adds anything.

## Later

- [ ] Android as a full node, as far as the operating system allows it.
- [ ] MSIX/Store channel next to the MSI, with the in-app updater off in that
      build.

## Completed

- **0.0.24** — first release with one fixed Android key; the updater reads
  GitHub releases and downloads the right file per platform with a sha256
  check.
- **0.0.23** — 34 features built (plan mode, memory, goals, effort, usage,
  cron, speech, import, steer, research, archive, safety, knowledge, hooks,
  SDK, roles, browser, computer use, generation, workspace, git, CLI, webhooks,
  device control), new chat opens itself.
- **0.0.22** — photos through the chain, checkpoints in the UI, share sheet,
  Wikipedia fallback.
- **0.0.21** — real MCP client, approval banner, export with attachments.
- **0.0.20** — web tools via plugins, env/skills/workspace travel as content.
- **0.0.1** — four release assets from CI under one tag.
