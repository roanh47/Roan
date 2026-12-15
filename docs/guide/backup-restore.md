# Backup, restore, and export

Your chain already lives in full on both your devices, which covers
losing one of them. Backups cover the rest: a bad restore, a deleted
`.Roan`, both devices gone, or wanting a copy that is not on any device
in the chain. All of it is under **Settings → Sync**, below the device
list.

## Scheduled backups

The **Backups** card backs up this device's chain and config on a
schedule. Out of the box it is on, daily, keeping the newest few bundles;
the card states the current truth in words ("On: this device backs up
its chain and config (…), keeping the newest …" or "Off: no scheduled
backups."). Controls:

- **Schedule** — **Every day at 03:30**, **Every day at 12:00**,
  **Every Sunday at 03:30**, **Every 24 hours**, or **Every 12 hours**.
- **Keep newest bundles** — how many bundles this device retains.
- **Turn scheduled backups off** / **Turn scheduled backups on**.
- **Back up now** — write and verify a bundle immediately; the card
  confirms "Backup written and verified: <path>."

The schedule is the same on every device (it is a synced setting, so
turning it off turns it off everywhere), but each device keeps its own
bundles in its own backups folder, and the card shows the latest one on
this device with its event and chat counts, "verified against its
manifest". A bundle that fails verification is refused rather than
trusted, at write time and at restore time.

Two things to do with that:

1. **Treat the backups folder as a secret.** The card says it plainly:
   "A bundle holds the whole chain and the config, including the model
   key — treat the backups folder as a secret." Anyone with a bundle has
   your history and your key. See [privacy](privacy.md).
2. **Copy a bundle off the device now and then.** A backup on the same
   laptop does not survive the laptop. Copy the newest bundle folder to
   a USB stick or a storage service you trust — remembering point 1,
   because that copy is as sensitive as the original.

A backup also only happens while a device is awake with Roan running; a
laptop closed for a week backs up when it next opens Roan, catching up
with one bundle.

## Export

- **One conversation:** in the drawer, the chat row's **Export as
  markdown** writes that conversation to a file on this device.
- **The whole chain:** **Settings → Sync → Export the whole chain
  (JSONL)** writes every event to a file and reports "Exported … events
  to <path>". A chain export contains everything a bundle does,
  including the config and key in its history — same secrecy rule.

Exports are for taking data out: reading it elsewhere, archiving a
finished project, or moving to a fresh chain. They are not a sync
mechanism; your devices already sync.

## Restore

The **Restore & import** card, directly under **Backups**, restores a
backup bundle folder or a chain export file:

1. Type the path into **Backup bundle folder or chain file on this
   device** (the field's example shape is
   `~/…/backups/backup-… or ~/…/exports/chain-….jsonl`).
2. Tap **Restore chain backup…**. The confirmation says exactly what
   happens; **Keep current chain** backs out, **Park current & restore**
   proceeds.

Restore replaces this device's chain with the backup's. The backup is
verified against its manifest checksum first, and a changed or truncated
one is refused before anything moves. The current chain is parked aside
first — exported and archived under a timestamp, never deleted — and
Roan restarts into the restored chain. Other devices keep the chain they
have; a restored chain is its own, so restoring the laptop does not
rewind the phone. If you restore because a device died, the surviving
device usually makes restore unnecessary: install Roan on the
replacement and [join with an invite code](pair-devices.md) instead.

The same card imports one exported conversation back in:
**Conversation export file on this device**, then **Import
conversation**, adds it as a new chat in this chain ("Imported "…" (…
messages) as a new chat."). That is the way back for a conversation you
exported and later want in the chain again.

## If Roan will not start

If the chain database is corrupted, Roan recovers from the newest
verified backup bundle or chain export for the same chain, quarantining
the damaged files aside rather than deleting them; with no verified
backup it refuses to start rather than silently starting empty, and says
so. This is the practical reason to leave scheduled backups on and copy
a bundle off-device occasionally: recovery can only use a backup that
exists.
