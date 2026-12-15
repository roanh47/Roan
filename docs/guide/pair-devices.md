# Pair your laptop and phone

Adding a device means joining it to your chain with an invite code. The
joining device adopts the chain — its history, settings, model, and key
become the device's own — so there is nothing else to set up on it. No
server is involved: the two devices talk to each other directly, which
means both must be awake and able to reach each other while joining. The
same Wi-Fi works; [Tailscale](networks.md) works when they are apart;
school Wi-Fi often does not, and [networks](networks.md) covers that.

## Invite from the device that has the chain

On the laptop (the device where you created the chain):

1. Open **⚙ Settings → Sync**. The screen's line is "Every device runs
   its own Roan; the chain keeps them equal."
2. Tap **Invite a device**. The code appears with a **Copy** button.
   (**Hide the invite** closes it again.)

Treat the code like a password. Whoever has it can join your chain and
read the whole history, including your model key. It does not expire and
cannot be revoked or made single-use today, so do not post it anywhere,
and do not send it through a channel you would not send a password
through. Showing it to your own phone's screen and typing or pasting it
yourself is the intended path; there is no QR code to scan.

## Join on the new device

On the phone, with Roan freshly installed:

1. Open Roan. On **Start on this device**, under **Join an existing
   chain**, paste the code into the **invite code from the other device**
   field.
2. Tap **Join**. Keep both devices awake and on the same network while
   it works. The phone pulls the chain and adopts it; a long history
   shows as syncing progress on **Settings → Sync** (**History**:
   "syncing #… of #…", then "up to date at #…").

Joining adopts; it does not merge. If the joining device had local Roan
state of its own, that state is parked aside on that device (moved, never
deleted) rather than pushed into your chain. The only way local data
becomes chain data is creating a new chain, once per person.

If joining is refused, the screen shows the reason and what to do about
it. The common ones:

- "this is not a Roan invite code" — the paste is incomplete. Copy the
  whole code again; it is one long line and a missing piece makes it
  unreadable.
- "this invite code is from another version of Roan" — update Roan on
  both devices to the same version, then join again.
- "This device is already on another chain…" — the phone belongs to a
  different chain. Leave that chain first (**Settings → Sync → Leave
  this chain**, which archives its history on the device), then join.
- It just stalls — the devices cannot reach each other. That is a
  network problem, not a code problem: see [networks](networks.md). An
  unreachable inviter is not a failed join; the links retry on their own
  and catch up when the devices can meet.

## Check that it worked

On either device, **Settings → Sync** shows:

- **Link** — "live with 1 node" when the other device is connected,
  "this device only" when it is not reachable right now.
- **Nodes in this chain** — both devices, with a live dot, **this
  device** marking the one in your hand. Tap the pencil to rename a
  device; the rename rides the chain, so every device shows the same
  roster.
- **Links** — each connection's state and how far behind it is, or "No
  peer link is open. The other devices will be dialed again
  automatically."
- **Self-test** — **Test sync** writes one probe event and checks that
  every device confirms it. "every device confirmed" is the proof the
  pair really syncs.

Then send a message on the phone and watch it appear on the laptop. The
turn ran on the phone; the laptop just holds the same chain.

## Living with two devices

- **Either device can be off.** A sleeping laptop does not block the
  phone. Each device holds the whole conversation, answers on its own,
  and syncs when both are awake and reachable. There is no "main"
  device to keep running.
- **One turn at a time.** Only the device where you typed runs the turn;
  the other reads. Two devices cannot run a turn at the same time — that
  is a lock, not ownership.
- **Settings are shared.** Provider, key, permissions, schedules,
  appearance, notifications — change it on one device and it is changed
  on the other. The exceptions are the local `workspace/` folder and
  anything outside `.Roan`, which belong to one device.
- **Tools run where the turn runs**, with one explicit exception: asking
  Roan to look at a file on the other device goes through an addressed
  request to that device (for example an `@node:path` mention), never a
  silent look at the wrong disk. If the other device is asleep, that
  request waits for it to wake.

## Leaving a chain

**Settings → Sync → Leave this chain** asks first ("Leave this chain?
The history stays on this machine under a timestamped archive — nothing
is deleted"), with **Stay** and **Leave**. After leaving, Roan comes back
as an empty start: create a new chain or join one with a code. Leaving
does not remove the device from the other devices' roster history, and
it does not revoke the invite code — see [privacy](privacy.md) for what
that means if a device is lost.
