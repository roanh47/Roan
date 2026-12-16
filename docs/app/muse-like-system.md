# The Muse-like system

Owner direction, 2026-12-16: Roan should have the same product system as
Muse — the same sections, the same chat shape, the same orchestration
behaviour — with Roan's own colours and Roan's one architectural
difference: **center-less peer sync**. There is no cloud VM, no gateway
and no head server. Every device holds the whole chain, the turn runs
where the user typed, and laptop + phone is a complete setup.

This page is the specification. It is not a claim that all of it is
built. The last section lists, honestly, what exists, what is partial
and what is missing; `docs/manager/truth.md` carries the same gaps as
status rows. The visual target is mockup v2 (Muse layout in Catppuccin
Mocha + pink, approved direction 2026-12-16); the UI build round works
to that mockup and proves itself with screenshots before the owner
installs anything.

## Sections: Chat / Ideas / Goals / Library, nothing else

The app has exactly four top-level sections:

- **Chat** — the agent. Main chat plus side chats (below).
- **Ideas** — suggestions the agent prepares for the owner: things worth
  doing, drafted from memory, goals, schedules and recent work. The
  owner accepts, edits or dismisses; accepting one starts work in chat
  or as a tracked goal. Ideas are generated, never a second inbox the
  owner must maintain by hand.
- **Goals** — durable outcomes the owner is working towards, each with
  progress, next steps and the chats/work attached to it. A goal is not
  a todo item and not a schedule; concrete plans, commitments and
  deliveries track under the goal they serve.
- **Library** — everything the agent made or the owner saved: files,
  documents, artifacts, media, exports. One place, searchable, every
  item traceable to the chat that produced it.

Navigation follows the form factor, not a second design:

- **Phone:** bottom navigation bar, four items — Chat, Ideas, Goals,
  Library — line icons, active item in the accent colour.
- **Desktop:** the same four sections in the left shelf/sidebar.
- Settings, devices, models, skills, memory, schedules, jobs and the
  rest of today's Settings pages stay reachable from the shelf/profile
  area. They are not top-level sections and never compete with the
  four.

No Feed section. Proactive output lands in chat (and as Ideas where it
is a suggestion), not in a separate newspaper surface.

## The left shelf: main chat + side chats

Inside Chat, the left shelf is the chat list:

- One **main chat**: the owner's primary conversation with the agent,
  always present, pinned at the top.
- **Side chats** per topic: separate conversations with their own
  title and context, created from the shelf, so a topic does not flood
  the main chat.
- Shelf operations: create, rename, archive, delete, search (titles and
  message content), unread/activity and approval-waiting badges,
  pinned chats first.
- On the phone the shelf is a drawer over the chat; on desktop it is a
  persistent column that can collapse. Same list, same order, synced —
  the chat list is chain state, identical on every device.

## Chat surface

The conversation copies the Muse layout, in Roan's colours:

- **Header:** agent avatar (the owner's photo), name, status subtitle
  (sync state, working state), invite/action and overflow icons right.
- **Agent messages:** plain text, left-aligned, no bubble chrome.
  Tool traces, reasoning and cards sit in the same flow.
- **User messages:** solid accent bubbles, right-aligned, grouped when
  consecutive, timestamp closing a group.
- **Inline cards** in the flow, full width, one radius system:
  subagent-working (what it is doing, elapsed, stop), approval
  (what is being asked, dry-run preview, Approve/Deny), ask-user,
  document/artifact preview, task board, error with retry.
- **Reactions:** tapbacks on messages, stored as chain events so they
  sync to every device (today they are device-only; see gaps).
- **Typing indicator** while a turn or a delegated subagent is
  working, named for what is actually running.
- **Composer:** one rounded pill — attach (+) left, text field, mic,
  and a **small** circular send button inside the pill, shown/enabled
  when there is text. Drafts per chat, attachments, slash menu and
  `@file` mentions keep working as today.
- **Theme:** Catppuccin only — Latte, Frappé, Macchiato, Mocha × all
  14 accents — default **Mocha + pink**, synced picker, text size
  respected. The accent replaces Muse's blue everywhere: user bubbles,
  send button, active nav item, links, progress.

### Density: compact, phone-first, no scaled-up UI

Known defect, owner-reported 2026-12-16: the current UI is **scaled
up** — text, bubbles, composer and navigation are oversized relative
to the device, so the phone shows less conversation and everything
feels like a zoomed desktop page. The UI build round must fix this;
it is a defect to close, not a style choice.

The requirement is Muse-like compact scale at device scale, matching
mockup v2 proportions on a real phone:

- Body text at normal messaging size (about 15–16px equivalent on
  phone), timestamps and metadata clearly smaller, headers compact.
- Bubbles sized to their text with modest padding; a short message is
  a small bubble, not a banner.
- Composer pill one line tall at rest; send button a small circle
  inside it (mockup v2 halved v1's oversized button — that size is
  the ceiling, not a starting point).
- Bottom navigation compact: icon + small label, standard tab-bar
  height, no oversized touch slabs. Touch targets stay ≥44px by hit
  area, not by inflating the visible element.
- Cards compact: title, one or two lines of detail, actions; no
  dashboard-sized panels inside the chat flow.
- One spacing scale, one radius scale, one accent. Inconsistency
  between elements (the other owner complaint on mockup v1) is a
  defect of the same kind.
- Desktop uses the same density language at desktop scale; it is not
  the phone layout stretched, and the phone is not the desktop layout
  shrunk.
- Proof is visual: screenshots at real phone dimensions compared
  against mockup v2 before the owner installs. Text-size setting
  still scales from this compact base.

## Orchestration: the head chat talks, work delegates

The behaviour copies Muse's delegation model:

- **Head chat is the talking surface.** Conversation, decisions,
  status and quick hits (a single lookup, a short answer, a small
  edit) happen inline, immediately.
- **Tasks auto-delegate.** Anything multi-step — research, builds,
  fixes, file work, anything that would block the owner waiting —
  goes to a background subagent automatically, without the owner
  asking for delegation each time. The head chat acknowledges in one
  line and stays responsive; the owner can keep talking while work
  runs.
- **Subagents** run on the addressed node (peer sync: a subagent's
  tools execute where the work belongs), report progress on their
  inline card, can be steered from the head chat, and land their
  result as a new message when done. The head chat verifies results
  against disk/tests before calling anything done; a subagent summary
  is a report, not proof.
- **Durable board.** Long or multi-step work that must survive
  restarts lives on a Kanban-like board (todo / doing / done /
  blocked), synced in the chain, visible as a screen and as inline
  cards. Blocked items ask the owner in chat.
- **Scheduled / proactive work.** Cron-like schedules and standing
  checks run without being asked each time — reminders, recurring
  checks, morning/afternoon/evening looks — claimed exactly once
  across awake nodes (chain claim events), quiet hours respected,
  results delivered to chat or Ideas. Scheduled work is for later or
  repeated; subagents are for now; the board is for durable.
- **Approvals inline.** Anything consequential asks on an approval
  card in the chat where it arose, with a preview of what will
  happen. Approval state syncs; answering on any device answers
  everywhere.

## What stays Roan's

- **Center-less peer sync** over Tailscale/LAN: every node holds the
  full chain, any node can run a turn, offline phone keeps working
  and syncs on return. No account, no hosted relay, no always-on
  center required — laptop + phone is enough, which is the point for
  owners without a home server.
- **Own model, own key**, travelling in the chain env so every device
  can answer.
- **Catppuccin only**, owner's photo as the agent avatar, FOSS,
  signed installers from GitHub with in-app updates.

## Honest gaps (2026-12-16)

Exists today: chat list drawer with create/rename/archive/search/pin
and approval badges; grouped bubbles, timestamps, typing indicator,
device-only tapbacks; Catppuccin-only themes, Mocha + pink default;
inline approval and ask-user cards; delegate/Mini Roans tool;
per-conversation todo board; cron schedules with chain-claim
exactly-once firing; Goals panel inside Settings → Schedules;
HTML/SVG artifact preview inline.

Partial / wrong place:

- **Density:** current UI is scaled up (owner-reported defect above).
  Compact Muse-like scale is specified here, not yet built or
  screenshot-verified on a real phone.
- **Sections:** no Chat/Ideas/Goals/Library navigation. Goals exists
  as a panel buried in Settings; Ideas and Library do not exist as
  sections. Bottom nav (phone) and four-section shelf (desktop) are
  to build.
- **Main chat + side chats:** sessions exist and the drawer lists
  them, but there is no distinguished main chat pinned above side
  chats, and no side-chat framing in the UI.
- **Auto-delegation:** the delegate tool exists; the head chat does
  not yet delegate automatically by rule, and there is no structural
  enforcement (the Hermes orchestrator-gate pattern) in the daemon.
  Round 10 work on this was cancelled before merge.
- **Board:** todo board is per-conversation only; no cross-chat
  durable Kanban with blocked-asks-owner.
- **Reactions:** tapbacks are device-only; no chain reaction event,
  so they do not sync.
- **Library:** artifacts preview inline; there is no library surface
  collecting files/artifacts/media across chats.
- **Ideas:** no suggestion generation or Ideas surface.
- **Proactive:** cron fires turns; there is no standing
  morning/afternoon/evening proactive look, and firing while the app
  is closed on real devices is unproven.
- **Real-device proof:** UI rendering, density and feel on the
  owner's phone are unverified beyond his 2026-12-16 install report
  (UI looks like nothing, things in the wrong spot) — the UI build
  round closes this with screenshots before install, not after.
