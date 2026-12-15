# Install Roan

A release is six files named `Roan-<version>-<arch>.<ext>` (the Android
file carries no arch). Download the one for each device from the project's
releases page. Each file is
the whole node, not just a window: the app carries everything it needs,
so there is no separate runtime to install first.

| Platform | File | Install |
| --- | --- | --- |
| Windows x64 | `Roan-<version>-x64.msi` | Run it. |
| macOS (Apple Silicon) | `Roan-<version>-arm64.dmg` | Open it and launch `Roan.app` — on first launch it offers to move itself into Applications and relaunch from there. No dragging, no `.pkg`. Intel Macs are not covered by this build. |
| Debian/Ubuntu x86_64 | `Roan-<version>-x86_64.deb` | `sudo apt install ./Roan-<version>-x86_64.deb` |
| Fedora/RHEL x86_64 | `Roan-<version>-x86_64.rpm` | `sudo dnf install ./Roan-<version>-x86_64.rpm` |
| Arch x86_64 | `Roan-<version>-x86_64-pacman.tar.gz` | The AUR package source (`PKGBUILD` + `.SRCINFO`): extract it and run `makepkg -si`, which builds and installs the native `.pkg.tar.zst`. Once `roan-bin` is on the AUR, your AUR helper does this for you. |
| Android (arm64) | `Roan-<version>-arm64.apk` | Sideload it: open the file and allow "install unknown apps" for your file manager when Android asks. Needs Android 7.0 or later. There is no iOS build. |

Install on the laptop first and finish [first run](first-run.md) there;
the phone joins afterwards ([pair your laptop and phone](pair-devices.md)).
That order is not required, but it means the phone inherits a working
model and key instead of you setting them up twice.

## The warnings are expected

Roan's desktop builds are not signed with a paid developer certificate,
so each system complains once, in its own way. This is known and is not a
sign the download is wrong:

- **Windows** — SmartScreen warns and the publisher shows as unknown.
  Choose "More info", then "Run anyway".
- **macOS** — Gatekeeper refuses the first launch. Right-click
  `Roan.app`, choose Open, then Open again; or allow it under System
  Settings → Privacy & Security.
- **Android** — it is not a Play Store build, so Play Protect may flag it
  as an unknown developer. The APK is signed with Roan's own permanent
  release key, so later updates install in place over it.
- **Linux** — the packages have no distro signature; the integrity check
  is the SHA-256 published with the release asset, and in-app updates are
  verified against Roan's updater key.

If a warning says something different from the above — a different
publisher, a corrupted file — stop and download again rather than
clicking through.

## After installing

Open the app. The first screen is **Start on this device**; see
[first run](first-run.md).

Two habits worth knowing now:

- On desktop, closing the window stops Roan on that machine. Your other
  device keeps working; they sync when both are open again. If you want
  the laptop to open Roan when you log in, that is the **Start at login**
  switch under **Settings → Sync** (in the **This device and your
  desktops** card).
- On Android, Roan runs in a foreground service, so it can sync and run
  turns while the app is in the background. Android may still put it to
  sleep under aggressive battery saving; if sync seems to wait until you
  open the app, exempt Roan from battery optimisation in Android's
  settings.

## Updating

The app checks for an update once at start-up and shows a banner when one
exists; you can also check by hand in **Settings → About**. Windows (MSI),
macOS, `.deb` and `.rpm` update in-app from the signed
`latest.json` feed on the GitHub release (deb/rpm ask for your password —
the package manager owns `/usr`). Arch/AUR and Android cannot be updated
by that feed: download the new pacman tarball / APK from the same release
and install it (`makepkg -si`, or open the APK); the app tells you when
one exists and downloads the right file for your install format.

**Coming from an old AppImage install?** AppImage is no longer published
and there is no in-app update from it: manually download and install the
`.deb`, `.rpm`, or pacman/AUR package for your distro from the release
page. After that, deb/rpm installs update in-app as above and Arch updates
by downloading the new pacman tarball.

Updating replaces the app only — your `.Roan` data, chain, and keys are untouched.
Keep both devices on the same version: an invite code from a different
version is refused with "this invite code is from another version of
Roan".

## Uninstalling

Remove the app the way your system removes any app. Your data stays in
`.Roan` in your home folder (on Android, inside the app's private
storage). Delete that folder by hand only if you mean to lose the chain,
the device identity, and everything parked in it — and read
[backup, restore, and export](backup-restore.md) first.
