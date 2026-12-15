# Troubleshooting and FAQ

Start with the two screens that tell the truth: **Settings → Sync**
(link, history, nodes, **Test sync**) for anything device-to-device, and
**Settings → Doctor** (pass/fail checks, **Copy diagnostics**) for
anything else. Quote their output when asking for help; it beats
describing symptoms. **Settings → Logs** holds what Roan on this device
wrote while it worked, and **Settings → About** shows the version —
check both devices are on the same one before debugging anything else.

## Joining and syncing

**Joining stalls, or Link says "this device only".**
The devices cannot reach each other. School and guest Wi-Fi usually
isolate clients from each other; see [networks](networks.md) for the
fixes (home Wi-Fi, Tailscale, phone hotspot, or simply waiting — links
retry on their own and nothing is lost). Both devices must be awake,
with Roan open on the laptop (closing the window stops it there).

**"this is not a Roan invite code".**
The paste is incomplete or mangled. On the device that has the chain,
**Settings → Sync → Invite a device → Copy**, and paste the whole
one-line code again.

**"this invite code is from another version of Roan".**
Update Roan on both devices to the same version
(**Settings → About** shows the version and the update check), then make
a fresh invite and join again.

**"This device is already on another chain…"**
Leave the current chain first: **Settings → Sync → Leave this chain**
(its history is archived on the device, not deleted), then join with the
code.

**History says "syncing #… of #…" for a long time.**
A catch-up is in progress; a long history over a slow link takes a
while. You can type meanwhile — the turn runs on this device. If it
never finishes, check **Links** on the same screen for which connection
is behind, and run **Test sync**.

**Messages appear on one device but not the other.**
They will, when the devices next meet; each holds the whole chain and
they catch up on contact. If both are awake and reachable and it still
does not converge, **Test sync** names the device that is not confirming.

## Model and key

**"No model is chosen yet, so Roan has nothing to answer with."**
Pick one: **Settings → Models & keys**, add a provider, paste its key,
then choose a model in **Select a model**. See [first run](first-run.md).

**The provider rejects the key, or the model.**
A rejected key means the paste is wrong, the key was deleted at the
provider, or the account has no credit/access; fix it under
**Settings → Models & keys** (tap the provider, **Save key**). A missing
model means your account does not offer it; pick another in
**Select a model**. An unreachable provider is a network problem — check
the connection and send again.

**Turns work on the laptop but fail on the phone.**
The active provider is probably a local model at `127.0.0.1`, which only
exists on the laptop. Switch the active provider to a hosted one
(**Settings → Models & keys → Use this**) for phone turns, or accept
laptop-only answering. See [first run](first-run.md#or-run-a-local-model).

**A local model does not answer at all.**
The model server (Ollama, LM Studio, vLLM) must be running with a model
loaded, at the address you entered, ending in `/v1`. Check the port
against the server's own settings; the defaults are in
[first run](first-run.md#or-run-a-local-model).

## Everyday annoyances

**Roan keeps asking for approval.**
That is **Settings → Permissions** set to **Ask**, or a tool marked
ask-first under **Settings → Tools & rules**. **Accept edits** is the
usual resting state. A dangerous shell command asks in every mode, on
purpose.

**A schedule did not run.**
Schedules fire on a device that is awake with Roan running; there is no
server to run them while both devices sleep. Check the rhythm under
**Settings → Schedules** (times are local to the device that runs the
job), that it is **On**, and consider **Start at login** on the laptop.

**An attachment was refused.**
Photos and text-like files attach; other kinds are refused with the
reason shown, and a message carries a limited number of files. Zip
archives and binaries do not attach — paste the text, or put the file in
the shared workspace (**Settings → Workspace**) and attach it from
**Workspace files**.

**Notifications never arrive / arrive at night.**
**Settings → Notifications** holds the master behaviour, per-kind
switches, and **Quiet hours**. On Android, also check the system's
notification permission and battery settings for Roan; on desktop,
**This device and your desktops** under **Settings → Sync** holds the
desktop notification switch.

**The first screen's buttons stay greyed out.**
"Waiting for the daemon on this device to answer" — if it never does,
open **Daemon log → Load log** on that screen and quote it when asking
for help. Restarting the app is safe; creating or joining twice does not
make a second chain.

**Roan hit a snag drawing this screen.**
That is the render-crash recovery screen, not data loss: **Try again**,
**Reload Roan**, or **Copy diagnostics** and report it with the copied
text.

## FAQ

**Do I need a server or an always-on computer?**
No. A laptop and a phone are enough; each holds the whole chain and
answers on its own, and they sync when both are awake and reachable.

**Do I need a Roan account?**
No. You need a model provider account and key, or a local model. That is
the only account involved, and it is yours.

**Which device is the main one?**
Neither. The turn runs where you typed; the other device reads. There is
no hub to keep running.

**Can I use Roan on one device only?**
Yes. Everything works; add the second device whenever, or never.

**What happens if both devices are used while apart?**
Each appends to its copy and they reconcile when they meet; one writer
per turn keeps the order unambiguous. Sync is a catch-up, not a merge
you supervise.

**Is there an iPhone app?**
No — desktop (Windows, macOS, Linux) and Android. An Intel Mac is also
not covered by the current macOS build (Apple Silicon only).

**Can I scan a QR code to pair?**
Yes — the invite in **Settings → Sync** is shown as a QR square next to the
code. Scan it with the other device, or copy and paste the code. It works
once and expires after 15 minutes; make a fresh one if it lapses.

**How do I move to a new phone or laptop?**
Install Roan, join with an invite code from a device that has the chain,
and it adopts everything. Keep the old device until the new one shows
"up to date" and **Test sync** confirms every device.

**How do I get my data out?**
**Export as markdown** per conversation, **Export the whole chain
(JSONL)** under **Settings → Sync**, or a backup bundle from the
**Backups** card. See [backup, restore, and export](backup-restore.md).

**I deleted the app. Is my chain gone?**
No — uninstalling removes the program, not `.Roan`. Reinstall and your
chain is where you left it, unless you also deleted that folder. On
Android the data is in the app's private storage, so clearing app data
or uninstalling there does remove it; the other device and your backups
are the way back.
