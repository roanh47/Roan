# Roan user guide

Roan is one agent on your own devices. A laptop and a phone are enough:
there is no Roan account, no central server, and no always-on machine to
maintain. Each device runs Roan itself, holds the whole conversation (the
**chain**), and syncs with your other devices when both are awake and can
reach each other.

This guide is written for that setup — one person, a laptop, a phone, and
whatever network school, home, or a train gives you. Screen and button
names are quoted exactly as the app shows them.

## Contents

1. [Install Roan](install.md) — Windows, macOS, Linux, Android, and the
   warnings you will see on first launch.
2. [First run](first-run.md) — **Create a new chain**, pick a provider and
   model, paste a key, or use a local model instead.
3. [Pair your laptop and phone](pair-devices.md) — the invite code,
   joining, and what joining does to the second device.
4. [School networks and Tailscale](networks.md) — why joining stalls on
   school Wi-Fi, and the ways around it.
5. [Everyday use](everyday.md) — chats, attachments, approvals,
   schedules, and search.
6. [Backup, restore, and export](backup-restore.md) — scheduled bundles,
   restoring, and taking a conversation or the whole chain out.
7. [Privacy: what travels, what stays](privacy.md) — chain sync, your
   model key, secrets, and what a copied chain reveals.
8. [Troubleshooting and FAQ](troubleshooting.md) — the common failures,
   in the words the app uses for them.

## The shape of it, in one paragraph

You install the app on each device. On the first device you create a
chain and choose a model; on the second you join with an invite code and
it adopts the chain — history, settings, model, and key included. From
then on both devices are equal: type on either one and the turn runs on
that device, with that device's files and tools. Settings changed on one
are changed on the other. When a device is asleep or unreachable, the
other keeps working and they catch up when they meet again. Nothing in
the middle stores or forwards your conversation.

## Where things live

Two places, and they have nothing to do with each other:

- **The app** is the program. It installs like any other app, and an
  update replaces it completely. Nothing of yours is in it.
- **`.Roan`** in your home folder is everything that is yours: settings,
  keys, conversations, memory, skills, files. The installer never touches
  it, and uninstalling the app does not remove it.

You do not need to open `.Roan` for anything in this guide. Everything
below happens on a screen in the app.
