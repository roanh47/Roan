# Installing Roan

A release is four files, one per platform, named `Roan-<version>-<arch>.<ext>`
(the APK carries no arch). The current published release is **v0.1.9** with
all seven assets, built by `.github/workflows/release.yml` on a version tag.
Packaging details are in `docs/ops/packaging.md`; the release flow is in
`docs/ops/release.md`.

## The four artifacts

| Platform | File | Install |
| --- | --- | --- |
| Windows x64 | `Roan-<version>-x64.msi` | Run it; `msiexec` performs the in-place upgrade. |
| macOS arm64 | `Roan-<version>-arm64.dmg` | Open, drag `Roan.app` into Applications. Apple Silicon only. |
| Linux x86_64 | `Roan-<version>-x86_64.AppImage` | `chmod +x` the file, then run it. Portable; the bare `linux-x86_64` updater entry. |
| Debian/Ubuntu x86_64 | `Roan-<version>-x86_64.deb` | `sudo apt install ./<file>`; updater entry `linux-x86_64-deb`. |
| Fedora/RHEL x86_64 | `Roan-<version>-x86_64.rpm` | `sudo dnf install ./<file>`; updater entry `linux-x86_64-rpm`. |
| Arch x86_64 | `Roan-<version>-x86_64-pacman.tar.gz` | PKGBUILD/.SRCINFO AUR source; extract + `makepkg -si` builds the native `.pkg.tar.zst`. No updater entry — the Tauri updater cannot install this format. |
| Android arm64 | `Roan-<version>.apk` | Sideload. Needs Android 7.0 (API 24) or later and "install unknown apps" for the file manager. The daemon runtime is arm64-only, so other ABIs carry no Node. |

Each artifact is the whole node, not just a window: the desktop builds carry
the daemon as a sidecar the shell starts (and stops when the window closes;
start-at-login is an opt-in switch in Settings), and the APK carries it
in-process on libnode under a foreground service. No separate Node install is
needed. First launch offers **create a chain** or **join one** with a code
from a device that already has it.

Real Windows/macOS launches and a real phone are still unverified — the
artifacts are built and published, the device proof is open
(`docs/manager/truth.md`).

## Signing, honestly

- **Windows** — no Authenticode certificate. SmartScreen warns on first run
  and the publisher shows as unknown. "More info" → "Run anyway".
- **macOS** — ad-hoc signed, no Developer ID and no notarisation ticket.
  Gatekeeper refuses the first launch; right-click `Roan.app` → Open → Open,
  or allow it under System Settings → Privacy & Security.
- **Linux** — the AppImage has no embedded GPG signature. The in-app
  updater verifies the minisign signature in the published `latest.json`
  feed; a manual download's integrity check is the SHA-256 GitHub
  publishes per asset.
- **Android** — signed with Roan's own permanent release key, checked in CI
  against `signing/android-cert-sha256.txt` before publishing, so updates
  install in place. It is not a Play Store build; Play Protect may flag it as
  an unknown developer.

No key, certificate or notary credential belongs in this repository, and none
is in it. An unsigned desktop build warning is expected; that is not a bug
report.

## Linux launcher entry

An AppImage adds nothing to the application menu, and no helper writes
an entry for you. By hand, as `~/.local/share/applications/roan.desktop`
with the absolute path to wherever the AppImage sits:

```ini
[Desktop Entry]
Type=Application
Name=Roan
Exec=/home/<user>/Roan-<version>-x86_64.AppImage
Icon=roan
Categories=Development;
Terminal=false
```

## Where `~/.Roan` lives

All state hangs off one directory, the same name on every platform:

```
Linux     /home/<user>/.Roan/
macOS     /Users/<user>/.Roan/
Windows   C:\Users\<user>\.Roan\
Android   /data/data/dev.roan/files/.Roan/   (app-private)
```

It holds `config.json` and the rest of the synced env, `secrets/` (identity
and control credential, mode 0600), `state/` (`chain.db`, this device's copy
of the chain), `workspace/` (this device only) and `synced-workspace/`
(shared files; also the turn's working directory). `ROAN_HOME` overrides the
root; nothing else should. The daemon creates the directories on first start,
so the folder may not exist until then.

Uninstalling the app does not remove this folder. Delete it by hand only if
you mean to lose the chain, the identity and the parked env.
