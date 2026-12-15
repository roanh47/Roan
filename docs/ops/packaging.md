# What a release is

Roan ships as an app, not a page. This page describes what a release contains on
each desktop platform, what signs it, what a person still has to do by hand, and
what the helpers in `src/packaging/` actually do — and don't.

Releases are built and published from this tree: v0.1.9 is current, with all
four assets, produced by `.github/workflows/release.yml` on a version tag.
The "Not yet true" section at the end says where the gaps remain (signing,
store listings, device proof).

## 1. One UI, one shell

The interface is plain frontend code in `web/`: React, Vite, no router, no login
page. `npm --prefix web run build` writes `web/dist/`. `vite.config.ts` sets
`base: "./"`, so `dist/index.html` loads its assets relatively, from disk rather
than from an origin. That is what makes the same bundle work inside a native
window and inside an Android WebView.

The desktop shell is Tauri in `src-tauri/`. `tauri.conf.json` points
`build.frontendDist` at `../web/dist`. The bundle is compiled into the
binary by `tauri::generate_context!()`, so the app opens standalone: no local
server, no `localhost` URL. The window is declared in config — one window
labelled `main`, dark theme, 1180×780 (minimum 760×520).

The shell starts the agent: the daemon ships as a sidecar binary
(`roan-daemon`, built by `scripts/build-sidecar.mjs`) that `lib.rs` spawns,
hands the control credential and `ROAN_APP_EXE`, and kills on window exit. It
also exposes the native `notify` and `take_deep_link` commands and captures
`roan://` links from argv (and macOS `RunEvent::Opened`). Packaging therefore
ships shell + bundle + daemon; the Android build instead bundles the daemon
as one JS file run in-process on libnode.

## 2. What a release is

A tag of the form `v<version>`, where `<version>` matches `version` in
`src-tauri/tauri.conf.json` (currently 0.1.9, and every copy agrees:
`package.json`, `web/package.json`, `Cargo.toml`, `src/version.ts`, the
workflow's `APP_VERSION`). Four files hang off it — one Windows, one macOS,
one Linux, one APK — named `Roan-<version>-<arch>.<ext>` (APK without arch)
and nothing else; the publish job deletes strays and fails on a missing file.

| Platform | Artifact | Produced by |
| --- | --- | --- |
| Windows x64 | one `.msi` installer (WiX) | `tauri build --config src-tauri/tauri.desktop.conf.json --bundles msi` |
| macOS arm64 | `.dmg` | `--bundles dmg --target aarch64-apple-darwin` |
| Linux x86_64 | `.AppImage` | `--bundles appimage` |
| Android arm64 | `.apk`, release-signed | `tauri android build --apk --ci`, re-signed and cert-checked |

Each platform builds on its own machine. A Tauri app links against the system
webview — WebView2, WKWebView, WebKitGTK — so there is no cross-compiling a
desktop bundle from one host.

## 3. Windows

The artifact is a single Windows Installer package, `Roan-<version>-x64.msi`.
It carries the app, the web bundle and the daemon sidecar; `msiexec` performs
the in-place upgrade, which is also how the in-app updater applies it.

Nothing signs it. Authenticode needs a code-signing certificate and a
`signtool` step on the build machine, and neither exists here. Until that
changes, Windows shows the publisher as unknown and SmartScreen warns on first
run. The signing certificate is not a build input anyone can commit; it is
purchased, identified and stored by the owner of the project.

Manual steps: obtain and hold the certificate, sign the `.msi` (and the app
binary it wraps), verify the signature on the file itself, and install it on a
clean machine to see the real warnings a user would see. None of this exists
yet; the published MSI is unsigned and has never been launched on a real
Windows machine.

## 4. macOS

The artifact is a `.dmg` for Apple Silicon. It holds `Roan.app`; the user drags
it into Applications. Only arm64 is built: a universal binary would roughly
double the download for the older Macs this does not target.

Distribution signing is absent. CI signs ad-hoc (`APPLE_SIGNING_IDENTITY:
"-"`), which keeps Apple Silicon from calling the app "damaged" but does not
satisfy Gatekeeper. A real release needs a Developer ID Application
certificate, notarisation through `notarytool`, then `stapler staple` so the
ticket travels with the `.dmg` and works offline. Without that chain,
Gatekeeper refuses the first launch and the user has to right-click and
choose Open. The published DMG has never been launched on a real Mac.

Manual steps: an Apple Developer account, the certificate in the login keychain,
notary credentials held outside the repo, the submit-and-wait call, the staple,
and a first run on a Mac that has never seen the app.

The notarisation helper in `src/packaging/` lays this sequence out as data. It
does not call Apple and holds no credentials.

## 5. Linux

The artifact is an AppImage, `Roan-<version>-x86_64.AppImage`. It is one
executable file: the user makes it executable and runs it. It carries no
installer and no package metadata of its own.

There is no GPG signature. The practical integrity story is the SHA-256
GitHub publishes per asset, verified by the in-app updater on download; the
updater artifacts themselves are minisign-signed for the Tauri updater.

An AppImage also does not put anything in the application menu. A user who
wants a launcher entry needs one written to
`~/.local/share/applications/`, with the correct absolute path to wherever they
put the file. That entry is what the desktop-entry helper generates; installing
it remains a manual step, or a job for a real package format.

Manual steps: decide whether to sign, publish the checksum, install the desktop
entry, and test on a distribution that is not the build machine — different
WebKitGTK versions are the usual surprise.

## 6. The helpers in `src/packaging/`

These modules compute release metadata. Each is a plain function over data: a
version in, a string or object out. They do not run a build, do not open a
network connection, do not read or hold a key, and do not sign or upload
anything.

| Module | What it produces |
| --- | --- |
| `semver.ts` | strict `major.minor.patch` parsing, bumping and formatting |
| `icons.ts` | the size matrix per platform, the sizes missing from a set, canonical file names |
| `checksums.ts` | SHA-256 for a list of paths, and `sha256sum`-compatible text |
| `winget.ts` | a winget manifest object, plus double-quoted YAML for it |
| `desktop-entry.ts` | a `.desktop` file: name, exec line, icon, category |
| `notarize.ts` | the sign → zip → submit → staple plan as argument vectors |
| `github-releases.ts` | the update check, asset picking, planning and verified download |
| `update-flow.ts` / `update-feed.ts` / `updater.ts` | one-call update preparation; the Tauri updater feed shape |
| `appimage.ts`, `bundle-download.ts`, `changelog.ts`, `msix.ts`, `release-checklist.ts`, `release-manifest.ts` | AppImage handling, bundle download, changelog, MSIX shape, release checklist/manifest |

A few of them mirror values that already exist elsewhere: the manifest
identifier matches `identifier` in `tauri.conf.json` (`dev.roan`), which is
already publisher-and-app shaped, and the desktop category matches
`bundle.category` (`DeveloperTool`). The helpers are where those values are
meant to be read from one place rather than retyped.

Nothing here decides a version. `semver.ts` parses, bumps and formats; it does
not read the config files. The copies currently agree at 0.1.9
(`tauri.conf.json`, `Cargo.toml`, `package.json`, `web/package.json`,
`src/version.ts`, workflow `APP_VERSION`), and the publish job fails unless
the tag is exactly `v` plus the `tauri.conf.json` version — but bumping every
copy is still a hand step.

`checksums.ts` reports a file it could not read instead of throwing, so a caller
can see the full set and decide whether a package may ship. `winget.ts` validates
its input and fails loudly, because winget rejects a bad identifier at
submission time. `notarize.ts` takes the *names* of credential environment
variables and emits a literal `$NAME` for the shell to expand — it never reads,
echoes or stores the values.

All of the modules above are in the tree, most with tests. The update path
(`github-releases.ts` + `update-flow.ts`) is live behind the daemon's
`update_check`/`update_download` requests and the About screen's update card;
the rest are metadata helpers the release process may call.

## 7. What a person does, in order

1. Pick the version and apply it to every copy by hand — the config, the
   manifests, and the tag.
2. Build the bundle: `npm --prefix web run build`, then build the shell on each
   target platform.
3. Sign, if and only if a certificate is in hand. This is the step that cannot
   be automated away, because the key is not in the repository and never will
   be.
4. Generate checksums, the winget manifest, and the desktop entry from the
   finished files.
5. Tag `v<version>`, matching `tauri.conf.json` exactly.
6. Install the result on a machine that has never run Roan before.

`.github/workflows/release.yml` runs steps 2 to 5 on tag pushes, one job per
platform, and collects exactly one file from each. It has produced published
releases (v0.1.9 current, four assets); artifact names come from the
workflow's `APP_VERSION`, which must be bumped with the rest. A
`release-dry.yml` twin builds the same four without publishing.

## 8. Not yet true

- **No desktop code signing.** The MSI is unsigned (SmartScreen warns), the
  DMG is ad-hoc signed and unnotarised (Gatekeeper warns). No certificates or
  notary credentials are in the repo; none should ever be added. The APK is
  the exception: release-signed with the permanent key, cert-checked in CI.
- **No store listings.** No Microsoft Store, Mac App Store, Flathub or Snap
  entry exists. Distribution is a file the user downloads.
- **No Tauri updater feed.** `tauri.conf.json` names a `latest.json` endpoint
  and bundles are updater-signed, but the release publishes no feed, so the
  in-app update path is the GitHub-releases check (`docs/ops/updates.md`),
  which downloads and verifies but does not silently install.
- **No device proof for the desktop artifacts.** The MSI and DMG have never
  been launched on real Windows/macOS; the AppImage has a headless smoke run
  (`docs/ops/release.md`).
