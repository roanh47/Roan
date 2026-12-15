# Privacy: what travels, what stays

Roan has no account and no central server, so there is no company copy of
your conversation to leak, subpoena, or train on. What exists is: your
devices, the network between them, and your model provider. This page is
the honest map of what goes where.

## What syncs between your devices

Everything in `.Roan` that is yours, by design: conversations, settings,
provider and model, **the API key**, sign-ins and tokens for connections
you set up, skills, memory, commands, tool rules, permissions, schedules,
and every switch in **Settings**. That is what makes the phone able to
answer the moment it joins, and a setting changed on one device changed
on the other.

The key travelling is deliberate and worth understanding: it is in every
device's copy of the chain and in the chain's history, stored as plain
JSON with owner-only file permissions, not encrypted at rest. Anyone who
can read a device's chain database, a chain export, or a backup bundle
can read the key. Treat all three as being as sensitive as the key
itself — which is also why the invite code, which hands over the whole
chain, is a password.

Exactly two kinds of your state do not sync:

- the local `workspace/` folder on each device, where Roan builds and
  scratches on that machine only;
- anything outside `.Roan` — your Documents, a project folder — which
  belongs to that device unless a turn there reads it into the
  conversation (at which point what it read is in the chain, like any
  tool output).

Two folders are the syncing mechanism itself and stay per-device:
`secrets/` (this device's identity, the peer token, and the control
credential — the things that tell your devices apart) and `state/` (this
device's copy of the chain database). Nothing you set or save lives in
either.

## What leaves your devices

- **To your model provider:** each turn sends the conversation context,
  your message, attachments, and tool results to the provider you chose,
  under that provider's terms. Roan adds no middleman, but the provider
  sees what you send it. A local model (see [first run](first-run.md))
  removes this entirely for turns on that machine.
- **Between your devices:** chain events travel directly, device to
  device, over your Wi-Fi or your tailnet. On Tailscale the traffic is
  encrypted by Tailscale; on a plain LAN it goes over the local network
  to the other device. No Roan-operated relay stores or forwards it.
- **To services you connect:** connections, web search, and similar
  features talk to the services you configured, with the tokens you gave
  them, when a turn uses them.

## The invite code, and losing a device

The invite code is a one-time bearer secret: whoever redeems it first can
join and read the chain. It expires after 15 minutes and can be revoked
before use in **Settings → Sync**, where a device can also be revoked for
good — it stops syncing and its old credentials stop working. Practical
consequences:

- Never post the code, and share it only with your own devices.
- If a device is lost or stolen, assume its copy of the chain — history
  and key included — is readable by whoever has it, the same as any
  unlocked app data. Rotate your provider API key (make a new one at the
  provider, paste it under **Settings → Models & keys → Save key**, then
  delete the old one at the provider), and do the same for connection
  tokens you care about. The chain itself cannot be un-shared from a
  device that already holds it; starting a fresh chain on the devices
  you still own is the clean break, at the cost of the old history
  staying only in your backups and exports.

## Approvals are the other privacy control

What Roan may do unasked is yours to set: **Settings → Permissions**
(**Ask**, **Accept edits**, **Open**), per-tool rules under
**Settings → Tools & rules**, and an audit trail under
**Settings → Audit**. Reading is never gated by the permission mode, but
what Roan reads into a turn becomes chain history and is sent to the
provider as context — so point Roan at folders you are comfortable
sharing with your provider, and use **Ask** while you learn its habits.
See [everyday use](everyday.md#approvals).

## What Roan does not do

- No account, no telemetry server, no cloud copy of the chain.
- No key or token in logs or error messages, by rule; error text is
  scrubbed of the configured key before it is stored.
- No silent merging on join: a joining device adopts your chain and
  parks its own local state aside; it never pushes its state into yours.
