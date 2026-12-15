# School networks and Tailscale

Roan's devices find and talk to each other directly. There is no relay
and no server in the middle, which is the point — and also why the
network matters. Two devices can sync when they share a network that
lets them reach each other, or when both are on your Tailscale network
(tailnet), which works from almost anywhere.

## Why school Wi-Fi breaks joining

Most school (and many café, hotel, and guest) networks use *client
isolation*: your laptop and phone can both reach the internet, but the
access point refuses to let them talk to each other. Some also block
VPNs, or only allow web traffic out. On such a network, joining stalls,
**Settings → Sync** shows **Link: this device only**, and **Links** says
"No peer link is open." Nothing is broken and nothing is lost: each
device keeps working on its own and syncs later, when they can meet.

Note what still works on school Wi-Fi: chatting. The turn runs on the
device in your hand and calls your model provider over the internet, so
a single device is fully usable. Only device-to-device sync and joining
need the devices to reach each other.

## The fixes, in order of effort

1. **Join at home, sync anywhere.** Pairing is the one moment both
   devices must definitely meet. Do it on home Wi-Fi once; afterwards,
   sync simply waits for the next time they can reach each other.
2. **Use Tailscale.** Install Tailscale on the laptop and the phone, sign
   both into the same account, and keep it connected. Your devices then
   have stable addresses for each other regardless of which Wi-Fi either
   is on, and Roan discovers peers over the tailnet automatically. This
   is the setup that makes laptop-plus-phone feel like one agent at
   school, at home, and in between. Tailscale is a separate app with its
   own account and Roan does not bundle it, but Roan does guide you:
   **Settings → Tailscale & school networks** checks this device
   (installed → signed in → another device visible), shows the install
   steps for Windows, macOS, Linux and Android, and rechecks on demand.
   On Android there is no Tailscale command Roan can ask, so it looks
   for the phone's tailnet address instead and says so.
3. **Phone hotspot.** Turn on the phone's hotspot and join the laptop to
   it. The two devices are then on one small network that usually allows
   device-to-device traffic. Mind your mobile data: sync itself is
   small, but the laptop will use the hotspot for everything else too.
4. **Wait.** If the devices will meet at home tonight, do nothing. The
   links retry with backoff on their own; the chain catches up when they
   connect. **Test sync** on **Settings → Sync** confirms it afterwards.

## When Tailscale itself is blocked

Some school networks block VPN traffic outright, Tailscale included, or
force everything through a proxy. Symptoms: Tailscale shows connected
but no traffic passes, or it never connects on that Wi-Fi while working
fine at home. Roan cannot fix a network that forbids the connection, and
neither can any setting in the app. Your options are the hotspot above,
mobile data on the phone with the laptop on the hotspot, or waiting for
a friendlier network. Do not try to route around your school's network
policy beyond what it allows; syncing later is a designed state, not a
failure.

## Checking what Roan sees

**Settings → Tailscale & school networks** is the tailnet picture:
whether Tailscale is installed and signed in on this device, this
device's tailnet name and address, MagicDNS, which other devices are
online, and whether Roan answered on any of them — plus the fallbacks
above when the network blocks it. Roan has no relay and no hosted
fallback to switch on; the screen says that plainly instead of
pretending otherwise.

**Settings → Sync** is the chain picture:

- **Link** — "live with 1 node" or "this device only".
- **History** — "up to date at #…" or "syncing #… of #…", so you can see
  a catch-up in progress rather than guessing.
- **Nodes in this chain** — each device, its address, and whether it is
  live.
- **Links** — per-connection state and how far behind each device is.
- **Self-test → Test sync** — writes a probe and reports "every device
  confirmed" or which devices are still waiting.

If both devices are awake, on Tailscale or the same unrestricted Wi-Fi,
and **Link** still says "this device only" after a minute, restart Roan
on both (close the window on desktop; force-stop is not needed on
Android — reopening the app is enough), then check **Settings → Doctor**
and its **Copy diagnostics** button before asking for help. See
[troubleshooting](troubleshooting.md).

## A note on "Access outside the app"

Under **Settings → Sync** there is an **Access outside the app** card:
"Closed: each device only opens Roan for itself. Browsers on other
devices are refused." and an **Open it to my tailnet** button. That
controls whether a *browser* on another of your devices may open Roan's
interface; it is not needed for the laptop and phone apps to sync, and
leaving it closed is the right default. The **Pair another browser**
card above it is likewise only for opening Roan in a browser, not for
pairing the phone app — that is the invite code in
[pair your laptop and phone](pair-devices.md).
