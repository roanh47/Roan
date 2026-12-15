# Everyday use

## Chats

The conversation drawer (a column on a wide screen, behind the menu
button on the phone) holds **＋ New chat**, **◌ Temporary chat**, your
conversations, and **⚙ Settings** at the bottom.

- **＋ New chat** starts a fresh conversation. Old ones stay in the list
  and on every device; a chat has an ID, not an address, so it is the
  same chat on the laptop and the phone.
- **◌ Temporary chat** is "A chat that ends when you start another one;
  it is not kept in history".
- Each chat row offers **Rename**, **Export as markdown**, **Archive**,
  and **Delete**. Archived chats collect under **Archived (n)** at the
  bottom of the drawer (**Hide archived** folds them away again) and can
  be brought back with **Unarchive**. Archive is the tidy-up tool;
  delete is for chats you mean to lose.
- Editing one of your own messages branches the conversation from there
  ("Edit this message; sending branches the conversation from here")
  instead of rewriting history. **Regenerate** asks the last message
  again.
- While Roan is answering, you can keep typing: messages queue
  (**Queued messages**) and send when the turn finishes, and you can
  steer the running turn or **Stop** it.

The title bar shows the current provider and model — tap it to reopen
**Select a model** — and the **Thinking effort** (low, normal, high).
Switching model mid-chat is fine; the choice is part of the chain.

**Plan** in the composer turns on plan mode: "Plan mode: read-only
research, nothing is executed until you approve". Roan researches and
proposes a plan; **Approve plan** lets it proceed. Use it when you want
to see the approach before anything on the device changes.

## Attachments

Tap the **Add to the message** button in the composer and choose
**Photo or file** ("paste and drag-and-drop work too" — paste a
screenshot, or drag files onto the composer on the laptop). Photos and
text-like files attach; anything else is refused with a reason, and the
files that can attach still do when a sibling is refused. A message
carries a limited number of files, and the refusal says the limit when
you hit it.

**Workspace files** in the same menu attaches a file from the shared
workspace instead ("No files yet — save one in Settings → Workspace."
when it is empty). Files under **Settings → Workspace** are shared
across devices; the local workspace folder on each device is not.

Attachments become part of the chain and sync like everything else, so a
photo attached on the phone is in the conversation on the laptop. It is
also sent to your model provider as part of the turn — see
[privacy](privacy.md).

## Approvals

Roan can read freely, but actions that change something may ask first.
The question appears in the conversation itself: "Roan asks to use …"
(or "Roan asks to run a risky command with …: <reason>"), with a preview
of what will happen and **Approve** / **Deny** buttons. A chat with a
question waiting is marked in the drawer ("An approval is waiting in
this chat"), so you can answer from whichever device is in your hand —
the answer is a chain event, and the turn continues on the device that
asked.

How often it asks is **Settings → Permissions**:

- **Ask** — "Roan asks before anything that changes something — file
  edits, shell commands, sending, deleting. Reading never asks."
- **Accept edits** — "File edits run without asking. Shell commands,
  sending, deleting and other tools still ask."
- **Open** — "The default: tools run without asking, except the ones you
  marked ask-first under Tools & rules."

The choice syncs to every device. Two things ask in every mode: a
dangerous shell command, and any tool you marked ask-first under
**Settings → Tools & rules** (where each tool can be set to on,
**ask first**, or off). If you are new, **Ask** for the first week
teaches you what Roan actually does; **Accept edits** is a reasonable
resting state for schoolwork. **Settings → Audit** lists the decisions
made on that device — allowed, asked, refused — if you want to check
afterwards what ran.

## Schedules

**Settings → Schedules** holds tasks Roan runs on its own: "tasks that
run later". **Add schedule** takes a **Title**, a prompt ("What should
he do? (e.g. summarise my inbox)"), and a rhythm in the **Schedule**
field. The field's own examples are the language:

```text
every 30m · daily 07:30 · weekdays 07:30 · weekly mon 07:30 · once 2026-12-20 07:30 · in 2h
```

Times are local to the device that runs the job. A one-shot (`once …` or
`in 2h`) runs a single time, then switches itself off; give it a new
time to run it again. Each schedule can be toggled **On**/**Off** or
deleted with **Delete**; "Nothing scheduled." is the empty state.

The honest caveat for laptop-plus-phone: a schedule fires on a device
that is awake with Roan running. There is no server to run it while both
devices sleep, so a `daily 07:30` job runs when a device is up at or
after that time, not by magic at 07:30 sharp. **Start at login**
(**Settings → Sync**) helps the laptop be that device.

## Search

- **Search chats and messages** at the top of the drawer searches titles
  and message text across the whole chain, archived chats included.
  Results (**Search results**) jump to the matching message, and
  archived hits are marked **archived**.
- **Search settings** at the top of **Settings** finds pages and the
  deep items inside them by the words you would use — "quiet" finds
  **Notifications**, "dark" finds **Appearance**, "api key" finds
  **Models & keys**.
- The command palette searches commands and settings the same way
  ("Search commands"; ↑↓ to move, Enter to run, Esc to close), and
  typing `/` in the composer opens the slash menu. Slash commands are a
  shortcut to screens and to your own commands (**Settings → Commands**),
  never the only way to do something.

## Settings worth knowing

Everything in **Settings** syncs to all your devices. The ones a
classmate setup touches most:

- **Models & keys** and **Model roles** — provider, key, model,
  fallback, thinking effort.
- **Sync** — devices, invite, backups, restore, start at login.
- **Permissions** and **Tools & rules** — how much Roan may do unasked.
- **Schedules** — tasks that run later.
- **Notifications** — "what may interrupt you", per-kind switches, and
  **Quiet hours**. ("These choices apply to all your devices, like every
  setting.")
- **Appearance** — Catppuccin flavour (Latte, Frappé, Macchiato, Mocha;
  Mocha by default), **Accent colour** (all fourteen Catppuccin accents;
  pink by default) with a live bubble preview, and **Text size**; "every
  device of yours looks the same". The conversation itself is
  iMessage-shaped: grouped bubbles, timestamps, typing dots, and tapback
  reactions (on this device only for now — they do not sync yet).
- **Memory** — "What Roan remembers between chats. Correct or remove
  anything that is wrong."
- **Usage** — tokens and cost per day, across all devices.
- **Doctor** — pass/fail checks for this device and the chain, with
  **Copy diagnostics**.
- **About** — version, chain, node, and the manual update check.
