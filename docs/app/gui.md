# The app window

Roan has one window. `web/src/main.tsx` mounts a single React tree at `#root`;
there are no routes and no browser chrome. The same bundle is loaded by the
Tauri desktop shell, by the Android WebView, and by a browser the daemon
serves itself. All three talk to the daemon on the same machine over
`/ws` on port 6769, presenting the per-device control credential the shell
(or the daemon's loopback page) injects.

The desktop window is 1180 × 780, minimum 760 × 520, with normal decorations
(`src-tauri/tauri.conf.json`). `web/src/App.tsx` is the shell; screens live in
`web/src/screens/`, panels in `web/src/panels/` (28 components, 23 of them
`*Panel`), shared pieces in `web/src/components/`. Everything described here
is mounted; the dead components an older version of this page listed
(Onboarding, Sidebar, StatusBar, SettingsScreen, InviteCard, ToolTimeline,
layout.css, i18n.ts, …) were deleted.

## The frame

- **Title bar** (`TitleBar.tsx`): chain/device identity, the model pill
  (opens the model sheet in one tap), the effort control, connection state.
- **Rail** (`Rail.tsx`): the conversation drawer — new and temporary chats,
  search, session rows as a tree (a branch sits under the conversation it
  branched from) with rename, export, pin (pinned chats list first), archive
and delete, an archived fold,
  approval-waiting badges per conversation, and the Settings entry. On
  narrow screens it is a drawer; on wide ones it can stay open. Search
  covers titles, messages and attached file content, archived chats
  included; each hit shows a snippet and its match count, and selecting
  one opens that conversation scrolled to the matching message,
  highlighted, expanding the transcript's earlier window as needed.
  (Ctrl/Cmd+K is the command palette, not this search box.)
- **Conversation** (`Conversation.tsx` + `Transcript.tsx`): the transcript,
  the live stream, approval cards scoped to their conversation, the ask-user
  card, the queue bar, and the composer.
- **Settings** is a menu of pages (`web/src/settings.ts`,
  `screens/SettingsView.tsx`), not a drawer of panels: Models & keys, Model
  roles, Skills, Memory, Connections, Commands, Agent, Tools & rules (incl.
  the rate-limit knob), Hooks, Plugins, Workspace, Git (changed files plus
  the staged/unstaged diff), Appearance, Notifications (per-kind switches, quiet hours), Doctor, Import, Schedules, Mini
  Roans, Background jobs, Computer use, Checkpoints, Sync (devices, invite,
  access switch, notifications/autostart switches), Usage, Logs, Audit,
  Voice, Storage window, About (version, update card). The menu is
searchable: rows carry keywords and deep items inside pages (quiet hours,
text size, start at login, …) are results of their own that jump to the
page; the command palette offers the same list.

The target product system (four sections Chat/Ideas/Goals/Library,
main chat + side chats, Muse-layout surface, compact density,
auto-delegation) is specified in `muse-like-system.md`; this page
describes the UI as built today. Known defect (owner-reported
2026-12-16): the current UI is scaled up — oversized text, bubbles,
composer and navigation at device scale. Compact Muse-like density
matching mockup v2 is required and not yet built.

The palette has dark and light sides, chosen by the synced `theme` setting
(dark, light or system) via `data-theme` on the root; `web/src/theme.ts` and
`web/src/styles.css` hold the tokens. The Appearance page also sets the
synced text size (`fontSize`, applied as the `--font-scale` variable every
font-size multiplies by) and accent colour (`accent`, applied as
`data-accent`, which swaps only the accent tokens in both themes).

## Onboarding

`screens/OnboardingScreen.tsx`, shown when `state.onboarding` is true: create
a new chain, or join one by pasting an invite code. Create/join stay disabled
until the daemon answers, a refused join shows its recovery beside the error,
and the screen names the laptop-plus-phone path (same Wi-Fi or Tailscale,
school networks may block device-to-device traffic, no server). After
create/join the conversation carries the setup guide
(`components/SetupGuide.tsx`, derivation in `web/src/onboarding.ts`) until the
first answer lands or it is dismissed: pick a model (the untouched LM Studio
default does not count, `state.modelConfigured`), optionally add the second
device, send the first message. The steps tick from synced state and the
dismissal is the synced `setupGuideDismissed` setting, so the guide agrees on
every device; the invite stays visible in Settings → Sync so further devices
can join.

## Transcript

Rows fold from chain events (`web/src/conversation.ts` scopes them to the
open conversation; approvals are tagged with their session):

- `message`: a bubble, with **Copy message** and **Edit** — sending the
  edit branches the conversation from that point (`edit_branch`), keeping
  both histories. Attached photos and file-name chips render in the bubble.
- `assistant`: a full-width block with **Copy**, **Read aloud** (device voice
  or the configured speech server), **Regenerate**, and the turn's token/cost
  line when usage was reported.
- `reasoning`: a folded **Thought** block.
- `tool_call` / `tool_result`: collapsed traces with **Copy output** and the
  dry-run preview on approval cards; approval questions show the policy/
  danger/secrets reason.
- `error`: a red-ruled block with **Retry** when a user message precedes
  it: the last message is asked again whole (attachments included) through
  the regenerate route, checkpointed as `retry`. Unknown event types
  render as collapsed raw traces, so an older client survives a newer daemon.

Text and reasoning stream live (`stream` frames) before the closing events
land. A message you just sent appears as a pending bubble until the daemon's
echo clears it. Side questions (`/btw`) answer in a side card, outside the
conversation. The task list (`todo` events) opens as a To do / Doing / Done
board sheet from the title bar. An HTML or SVG code block in an answer
previews in place (Preview toggle, sandboxed frame).

## Composer

One rounded bar: textarea, attach, mic for dictation (device speech
recognition or the configured speech server; unsupported devices say so),
plan-mode toggle, and send.

- **Attachments**: the plus menu's "Photo or file", paste, and drag-and-drop
  all take several files at once. Photos are downscaled before they leave
  the device (at most 4); text-like files (txt, md, code, log, json, csv…)
  are read whole and carried inline with their name (at most 8, 64k
  characters each, 192k together), so they sync with the conversation and
  the model sees them again on later turns. Chips above the input remove a
  file before send. A PDF attaches as its extracted text (plain and
  FlateDecode content streams; a scanned or encrypted PDF is refused by
  name, since it holds no readable text), and a Jupyter notebook attaches
  as its rendered cells and plain-text outputs (rich HTML/script outputs
  are dropped, never rendered; an oversized notebook truncates with a
  marker instead of refusing). A binary, an oversized file or a
  photo this device cannot decode is refused with the reason on screen,
  never silently. `read_file` reads PDFs and notebooks the same way. Workspace files still attach as `@path` mentions (`@node:path`
  for another node's file), expanded by the daemon.

- **Enter** sends; **Shift+Enter** inserts a newline; IME composition is
  respected.
- **ArrowUp / ArrowDown** recall the prompts sent in this conversation
  (folded from the chain, so the list is the same on every device), from
  an empty field or with the caret at the very start; walking back past
  the newest hands the interrupted draft back. Multi-line editing and
  the slash/mention menus keep their arrows.
- **Drafts are per conversation**: switching chats parks the half-written
  draft and its attachments and restores the other chat's. The map is
  in-memory runtime state only — a draft is not synced or persisted
  (rule 9 covers user state; an unsent draft in one window is not).
- Typing `/` opens the slash menu: built-ins (`/new`, `/model`, `/plan`,
  `/sessions`, `/settings`, `/btw`) plus the owner's own commands from the
  chain. The menu is a shortcut — everything it does has a screen or button.
- Typing `@` offers workspace files; the daemon expands the mention's content
  into the turn.
- During a turn the draft **steers** it, further messages **queue**
  (queue bar, removable), and **Stop** cancels the turn and any waiting
  question/approval.
- Locked only while disconnected; the placeholder and the connection banner
  say why.

## Keyboard, notifications, deep links

| Key | Effect |
|---|---|
| Enter / Shift+Enter | send / newline |
| Ctrl/Cmd+K | command palette (fuzzy, focus returns on close) |
| shortcuts overlay | lists the fixed keybindings (not yet configurable) |

A `notify` frame (turn done, job done, approval or question waiting) becomes
an OS notification when the synced `notifications` setting is on and the
window is not focused: web Notification API in a browser, the shell's native
command on desktop, the Android service's log tail on the phone. Native
delivery is unverified on real desktops/phones.

`roan://` deep links route into the app (`web/src/deeplinks.ts`,
`useDeepLink.ts`): the desktop shell captures them from argv / macOS open
events, Android through a VIEW intent filter and a one-slot inbox the daemon
hands over (`take_deep_link`). There is no single-instance handling yet, so a
link clicked while the desktop app runs may start a second copy on
Windows/Linux.

## What is not here

Session tabs (one conversation at a time, by design), a versioned
artifacts/canvas surface (an HTML/SVG block previews in place, sandboxed
and inline-only — no network loads from a preview),
but there is no canvas with versions or editing), and read-only share
links. Math/LaTeX, mermaid diagrams (flowchart, sequence, state, class) and
configurable keybindings are
built. The full open list is `docs/manager/truth.md`.
