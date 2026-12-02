# Installing Roan

A release is six files covering four platforms, named
`Roan-<Platform>-<version>-<arch>.<ext>`. They are published on the GitHub
release page; the workflow in `.github/workflows/release.yml` builds and signs
them, and `tests/release-assets.test.ts` pins the exact list.

| Platform | File | Install |
| --- | --- | --- |
| Windows x64 | `Roan-Windows-<version>-x64.msi` | Double-click the MSI (Windows Installer: install, upgrade, uninstall, repair). |
| macOS arm64 | `Roan-macOS-<version>-arm64.dmg` | Open, drag `Roan.app` into Applications. Apple Silicon only. |
| Linux x86_64 | `Roan-Linux-<version>-x86_64.AppImage` | `chmod +x` the file, then run it. Portable: nothing is installed. |
| Linux x86_64 | `Roan-Linux-<version>-x86_64.deb` | `sudo apt install ./Roan-Linux-<version>-x86_64.deb` (Debian/Ubuntu). Adds a menu entry and an uninstall. |
| Linux x86_64 | `Roan-Linux-<version>-x86_64.rpm` | `sudo dnf install ./Roan-Linux-<version>-x86_64.rpm` (Fedora/SUSE). Same as the .deb for RPM distros. |
| Android | `Roan-Android-<version>.apk` | Sideload. Needs Android 7.0 (API 24) or later and "install unknown apps" for the file manager. |

Each installer carries the shell and the web bundle inside it. The app is a node:
on desktop it starts its own daemon sidecar, on Android the daemon runs
in-process on libnode as a foreground service. No separate daemon install is
needed, and the app is opened, not visited.

## Signing

- **Android** — signed with Roan's release key; every release is checked against
  `signing/android-cert-sha256.txt`, so a new APK installs over the previous one.
- **Windows and macOS** — unsigned. SmartScreen warns on first run ("More info"
  → "Run anyway"); macOS Gatekeeper needs right-click → Open on first launch.
- **Linux** — the AppImage carries no GPG signature; the `.deb`/`.rpm` are
  unsigned packages. No key or certificate belongs in this repository.

An unsigned desktop build is expected to warn; that is not a bug report.

## Where `~/.Roan` lives

All state hangs off one directory, the same name on every platform:

```
Linux     /home/<user>/.Roan/
macOS     /Users/<user>/.Roan/
Windows   C:\Users\<user>\.Roan\
Android   /data/data/dev.roan/files/.Roan/   (app-private)
```

It holds `config.json` (with the model key, because the config travels),
`state/chain.db` (the chain), `secrets/` (node id and peer token, mode 0600),
`workspace/` (the local, unsynced working folder) and `synced-workspace/` (the
part of the workspace every device gets). `ROAN_HOME` overrides the root.

Uninstalling the app does not remove this folder, and on Linux removing the
`.deb`/`.rpm` does not either. Delete it by hand only if you mean to lose the
chain and the identity.
