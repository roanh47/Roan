# First run

Open Roan on your first device — the laptop is the easier place to do
this. The first screen is **Start on this device**, and it offers exactly
two things: create a chain here, or join one that already exists.

## Create the chain

Tap **Create a new chain**. A chain is the conversation and everything
around it: your chats, settings, model, key, memory, and skills, kept as
one ordered history that every device you add will hold in full. Creating
it happens once per person, on the first device. Creating or joining
twice does not make a second chain, so if the screen seems stuck you can
safely try again.

If the buttons are greyed out, the screen says why: "Waiting for the
daemon on this device to answer — the buttons wake up when it does." The
daemon is the part of Roan that keeps the chain in sync; the app starts
it for you. If it never answers, open **Daemon log** at the bottom of
that screen and tap **Load log** — that text is what to quote when asking
for help.

After creating, an empty conversation shows the **Set up Roan** checklist:
**Pick a model and paste its key**, **Add your other device** (marked
optional), and **Send your first message**. Each step ticks itself off
from real state, on every device — finishing a step on the phone ticks it
on the laptop too. **Dismiss** hides the checklist everywhere.

## Pick a model and paste its key

Roan answers with a model you choose and pay for (or run yourself —
below). There is no Roan account and no server in between: your device
calls the provider directly with your key.

Tap **Choose a model** in the checklist, or go to **Settings → Models &
keys** (the **⚙ Settings** entry is at the bottom of the conversation
drawer; on a narrow screen, open the drawer with the menu button first).
Settings has a **Search settings** box if you would rather type "api key"
than scroll.

On **Models & keys**:

1. Under **Add a provider**, search the list for your provider and tap
   it. The list is the live models.dev catalogue, with a bundled snapshot
   as the offline fallback, so almost every provider is there.
2. Paste the API key you got from that provider and tap **Add**. If you
   do not have a key yet, you create one on the provider's own website,
   under its API or developer settings — Roan cannot make one for you.
3. Adding a provider opens **Select a model**. Search, then tap the model
   you want. The star (☆/★) marks a **Favorites** entry, and models you
   have used collect under **Recent**; both sync to your other devices.

The provider and key you set here travel with the chain, so the phone you
add later can answer too, with nothing to set up on it. That is
deliberate, and [privacy](privacy.md) spells out what it means.

To change things later, the same screen is the place: **Your providers**
lists what you have added (**key set** or **no key** beside each), tap one
to **Save key** with a new key, **Use this** to make it the active
provider, or **Remove** it. Tapping the provider name in the title bar
reopens **Select a model** to switch models. **Settings → Model roles**
holds the extras — **Thinking effort**, a **Fallback** model for when the
main one fails, and helper models — none of which you need on day one.

If the first message fails, the error usually names the cause: a rejected
key, a model the provider does not offer your account, or the provider
being unreachable. Fix the key under **Models & keys**, pick a model your
account actually has, or check the network, then send again. See
[troubleshooting](troubleshooting.md).

## Or run a local model

If you already run a model on your own machine — LM Studio, Ollama, or
vLLM — Roan can use it, with no key and no per-token cost. On
**Models & keys**, tap **Custom provider (URL + key)** and fill in:

- **Name, e.g. My server** — anything, for example `Ollama`.
- The server's address, ending in `/v1`: `http://127.0.0.1:11434/v1` for
  Ollama, `http://127.0.0.1:1234/v1` for LM Studio,
  `http://127.0.0.1:8000/v1` for vLLM (their default ports; use yours if
  you changed them).
- **API key (empty for a local server)** — leave it empty unless you
  started the server with a key.

Tap **Add**, then pick the model in **Select a model**. The model server
must be running and have a model loaded before Roan can answer.

Know the trade-off before you rely on it: `127.0.0.1` means "this
machine", so this provider only answers on the device running the model
server. The setting syncs to your phone like everything else, but the
phone has no model server at that address, so turns typed on the phone
will fail until you switch the active provider back to a hosted one
(**Use this** on **Models & keys**). A local model is a good laptop-only
setup, or a fallback; for laptop-plus-phone, a hosted provider is the
one that works on both. (The provider list also shows
**LM Studio (this machine)**, **Ollama (this machine)**, and
**vLLM (this machine)** entries; the custom-provider route above is the
reliable way to add them today.)

## Send your first message

Type in the **Message** box and send. The turn runs on this device, with
the model you picked. That is the whole setup — the remaining checklist
step, adding your other device, is [next](pair-devices.md) whenever you
are ready. Everything works on one device until then.
