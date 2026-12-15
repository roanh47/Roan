# The phone app

The phone is a node, not a window. It runs the daemon itself: its own identity,
its own `~/.Roan`, its own chain, and it reaches the other machines as a peer
over Tailscale.

## How the daemon gets onto the phone

Android refuses to start a binary that is not in the apk, and Tauri has no
`externalBin` there, so the daemon cannot be a sidecar the way it is on desktop.
It runs inside the app instead.

- **The runtime is a library.** `libnode.so` — Node 24 built from the
  nodejs-mobile recipe, `arm64-v8a`, 16 kB pages, NDK r27 — goes into
  `jniLibs/<abi>/`. `System.loadLibrary("node")` loads it; there is no separate
  `node` executable on the device.
- **The bridge is small.** `src-tauri/android/start-node.cpp` exposes
  `RoanNode.startNodeWithArguments` and calls `node::Start(argc, argv)` on a
  worker thread. It also points stdout/stderr at a log file, because a WebView
  host has no terminal: `filesDir/roan-daemon.log`.
- **The daemon is one file.** `src/daemon/main.js` is bundled by esbuild
  (`scripts/bundle-daemon.mjs`) into `assets/roan-daemon.js`, ~3 MB, CommonJS,
  with `ws` inside it and `node:sqlite` built into the runtime.
- **`RoanNode.ensureStarted()`** runs from the foreground service (and the
  activity), copies the bundle to `filesDir`, sets `ROAN_HOME=filesDir/.Roan`,
  `ROAN_LOG_PATH` and `ROAN_SHELL=android`, and starts it under a supervisor
  that restarts it after a clean return and backs off after a crash. Port,
  host and the control gate are the daemon's defaults, identical to desktop;
  the one thing Kotlin hands over is the tailnet address
  (`ROAN_PEER_ADVERTISE`), because Node's interface list cannot see the VPN
  tunnel. That one port is the page, `/ws` and `/peer`; there is no separate
  peer port.
- **The WebView talks to loopback.** `ws://127.0.0.1:6769/ws`, the same socket
  the desktop app uses. Cleartext to loopback is allowed by
  `res/xml/network_security_config.xml` and nowhere else.
- **A turn runs in-process.** `src/agent.ts` is the loop on every device:
  model → tool → model, with nothing spawned to run it.

`scripts/android-daemon.sh [abi ...]` does all of it, idempotently, after
`tauri android init`: it fetches libnode (cached in `~/.cache/roan/libnode`),
prunes `jniLibs` to the requested ABIs, copies the bridge and headers, bundles
the daemon, and patches the generated gradle project, manifest and activity.
`scripts/build-local.sh` calls it, and so does the Android job in
`release.yml`. Default is `arm64-v8a` only: four unstripped ABIs of the Rust
shell is what made the 0.0.2 apk 623 MB.

## What the phone does now

- Its own daemon on port 6769, kept running by a foreground service
  (`RoanService.kt`, `dataSync` type, `START_STICKY`) with an ongoing
  notification; the service tails the daemon log for `notify:turn-done` and
  posts a second notification when a turn finishes with the app closed.
- Its own identity: the first launch shows **create a chain** or **join one**,
  and creating works on the device without another machine being up.
- Every chain feature the daemon has: sessions, checkpoints, workspace sync,
  cron, env, remote `run_on_node`, notifications, deep links.
- Peers over Tailscale: the one port is reachable from the tailnet on
  `/peer`, and discovery finds the other machines the same way they find it.
- Share-sheet intake (text into the composer via a one-slot inbox,
  `take_shared`) and `roan://` deep links (VIEW/BROWSABLE intent filter,
  `take_deep_link`).
- **Where is the daemon?** in the app is now only for looking at another
  machine's daemon; empty means the daemon on this device. The value is stored
  under `roan.daemon.remote`, so an address saved by an older build is ignored
  rather than quietly pointing the phone at another machine.

## What is still missing

- **A real phone.** Everything above has emulator evidence (foreground
  service, insets/bars, onboarding, sync soak); no real device has run it.
  Share intake, deep-link delivery and notification delivery are unverified
  on hardware.
- **Other ABIs.** The daemon runtime is arm64-only (`arm64-v8a`); x86_64/armv7
  builds would carry no Node.
- **The store.** The APK is release-signed with Roan's permanent key and
  sideloaded; there is no Play listing or AAB.
- **Push / quiet hours.** Notifications are local (service log tail); there is
  no push channel and no quiet-hours setting.
- **Reboot restart.** The service is sticky, but nothing restarts it after a
  reboot until the app is opened.

## Joining a chain

A phone joins by adopting a chain that already exists, never by merging.

- The inviter gets an invite code: one string, base64url of
  `{ v, chain, token, host, port }`. Whoever holds it can read the chain, so it is
  a secret and is never logged.
- The phone pastes it. The code names a chain and a peer address, not a session,
  and the inviting node has no special role afterwards.
- The phone keeps the chain id and token as its identity (fresh node id),
  dials every host in the code, pulls the chain, and adopts its env — parking
  its own env aside under a timestamped folder so nothing is lost silently.
- Its own conversations and settings are not offered to the chain, not even as a
  diff. The only way local data becomes chain data is creating a new chain, once
  per person.
- Model/provider keys and sign-ins arrive with the env and travel in the
  chain on purpose (rule 7); the phone's identity, peer token and control
  credential never travel.

This follows the ground rules: no central service, one writer per turn, joining
adopts the chain. A phone that has pulled the events may read them; it may not
append until it runs a turn itself.

## The sync service

Android freezes a background app, so the phone runs a foreground service
(`RoanService.kt`, installed into the generated project by
`scripts/android-daemon.sh`), with one ongoing notification. Its type is
`dataSync`. The design below is what shipped, with the gaps named after it.

It does:

- hold the process and the peer connection open, so events keep arriving while
  the screen is off;
- keep the on-disk chain store in step, including catch-up after a network drop;
- (not yet) come back after a reboot;
- (not yet) a sync on/off switch of its own — it runs while the app is
  installed and started.

It does not:

- run a turn the user did not start, or make the phone a server others can drive;
- promise delivery during Doze or app standby. Those windows belong to the
  system; the UI says messages may arrive late, not that sync is instant;
- ask for a battery optimisation exemption by default. If offered, it is a
  setting with the trade-off written beside it;
- keep a second copy of the chain or a separate sync log. One store.
- On Android 15 and later the system caps `dataSync` at roughly six hours in any
  24, so the service must tolerate being stopped and resumed.

## The notification channel

One channel, created by the service:

- id: `roan`
- importance: low. It appears in the shade; no sound, no heads-up banner.
- one channel because every notification the app posts is the same subject:
  the node on this phone.

The ongoing notification ("Roan is running") and the turn-done notification
("Roan is done", from the daemon log tail) share it. Richer state (connected /
catching up / offline) is shown in the app, not in the notification.

## Sharing into a session

The app registers for the share sheet. As shipped, shared **text** is parked
in a one-slot inbox by the activity and handed to the UI by the daemon
(`take_shared`), landing as a draft in the composer. Nothing is appended
until the user presses send — sharing starts a message, it never sends one
behind the user's back. File shares, a session picker and size limits from
the original design are not built, and the whole path is unverified on a
real phone.
