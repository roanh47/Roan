# What a release is

Roan ships as an app, not a page. This page describes what a release contains on
each desktop platform, what signs it, what a person still has to do by hand, and
what the helpers in `src/packaging/` actually do — and don't.

Releases are built and published from this tree by
`.github/workflows/release.yml` on a version tag: six artifacts — MSI
(Windows only), DMG (macOS), deb, rpm and pacman/AUR tarball (Linux), APK
(Android). Historical note: the published v0.1.9 carried four assets
(msi, dmg, AppImage, apk); AppImage is removed, and CI proof of the
six-artifact set is not established yet.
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
`src-tauri/tauri.conf.json` (currently 0.1.9, and every copy agrees —
`npm run check:release` proves all eleven: both `package.json` files,
both lockfiles, `Cargo.toml`, `Cargo.lock`, `src/version.ts` and the
workflow's `APP_VERSION` included). Six installers hang off it — one
Windows MSI, one macOS DMG, three Linux packages (deb, rpm, pacman/AUR
tarball), one Android APK — named `Roan-<version>-<arch>.<ext>` (APK
without arch), plus the Tauri updater feed `latest.json` and the signed
updater artifacts it points at (`.sig` files, the macOS `.app.tar.gz`).
The feed's Linux entries are deb/rpm only (`linux-x86_64-deb`,
`linux-x86_64-rpm`); the bare `linux-x86_64` entry is removed. The
publish job deletes any other stray and fails on a missing installer or
an unsigned feed. The published v0.1.9 predates the feed and carries only
its four historical installers (msi, dmg, AppImage, apk); old AppImage
installs must manually download and install a deb/rpm/pacman package —
there is no in-app update from AppImage.

| Platform | Artifact | Produced by |
| --- | --- | --- |
| Windows x64 | one `.msi` installer (WiX) | `tauri build --config src-tauri/tauri.desktop.conf.json --bundles msi` |
| macOS arm64 | `.dmg` | `--bundles dmg --target aarch64-apple-darwin` |
| Linux x86_64 | `.deb`, `.rpm`, pacman/AUR tarball | `--bundles deb,rpm,pacman` (Tauri CLI 2.13+) |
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

Linux ships as packages only, three of them: `Roan-<version>-x86_64.deb`
(Debian/Ubuntu), `Roan-<version>-x86_64.rpm` (Fedora/RHEL) and
`Roan-<version>-x86_64-pacman.tar.gz` (the Arch AUR package source —
`PKGBUILD` + `.SRCINFO`; `makepkg -si` builds and installs the native
`.pkg.tar.zst`). The package manager owns the install under `/usr`,
including the launcher entry; there is no portable single-file build.

There is no distro/GPG signature. The practical integrity story is the
SHA-256 GitHub publishes per asset for manual downloads, and the
minisign-signed updater artifacts for the Tauri updater: deb/rpm installs
update in-app from `latest.json` (entries `linux-x86_64-deb` /
`linux-x86_64-rpm` only, asking for the user's password because the
package manager owns `/usr`), while Arch updates by downloading the new
pacman tarball. The bare `linux-x86_64` feed entry is removed, so an old
AppImage install cannot update in-app — it must manually download and
install the deb, rpm, or pacman/AUR package for its distro.

Manual steps: decide whether to sign, publish the checksum, and test each
package on a distribution that is not the build machine — different
WebKitGTK versions are the usual surprise. None of the three packages has
CI or real-distro proof yet.

## 6. The helpers that exist

`src/packaging/` holds exactly three modules, all on the live update
path. The metadata helpers an earlier version of this page listed
(icons, checksums, winget, desktop-entry, notarize, appimage, msix,
release-checklist, release-manifest, changelog) were deleted in round 3
as unreachable duplicates; git history keeps them, and nothing should
describe them as present.

| Module | What it does |
| --- | --- |
| `semver.ts` | strict `major.minor.patch[-prerelease]` parsing and comparison |
| `github-releases.ts` | the update check, asset picking, planning and verified download |
| `update-flow.ts` | one call that does all of it for the daemon's update requests |

Release-time generation lives in `scripts/`, not in the daemon:

| Script | What it does |
| --- | --- |
| `check-release.mjs` (`npm run check:release`) | every version copy agrees; Tauri config points at the real bundle, icons and updater feed; workflows only call scripts that exist; the dry run publishes nothing |
| `make-latest-json.mjs` | builds the updater feed from the bundler's `.sig` files; fails when nothing was signed |
| `changelog.mjs` (`npm run changelog`) | generates `CHANGELOG.md` from commit subjects in a range, verbatim |
| `build-sidecar.mjs` | bundles the daemon into the single executable the desktop shell spawns |
| `check-artifacts.sh` | after a release, asserts the published assets are the six installers plus `latest.json` (updater artifacts allowed, strays not) |

Nothing here decides a version. The copies currently agree at 0.1.9 and
`check:release` (in CI and in the publish job) fails when they drift,
but bumping every copy is still a hand step. The manifest identifier
matches `identifier` in `tauri.conf.json` (`dev.roan`) and the desktop
category matches `bundle.category` (`DeveloperTool`).

## 7. What a person does, in order

1. Pick the version and apply it to every copy by hand — the config, the
   manifests, both lockfiles and the tag — then run
   `npm run check:release` and regenerate `CHANGELOG.md`
   (`node scripts/changelog.mjs --from <last-tag> --out CHANGELOG.md`).
2. Build the bundle: `npm --prefix web run build`, then build the shell on each
   target platform.
3. Sign, if and only if a certificate is in hand. This is the step that cannot
   be automated away, because the key is not in the repository and never will
   be.
4. Generate checksums and the winget manifest from the finished files.
5. Tag `v<version>`, matching `tauri.conf.json` exactly.
6. Install the result on a machine that has never run Roan before.

`.github/workflows/release.yml` runs steps 2 to 5 on tag pushes, one job per
platform, and collects the six installers (the Linux job produces the deb,
rpm and pacman/AUR tarball). It has produced published releases (v0.1.9,
four historical assets including the since-removed AppImage); whether the
current six-artifact set builds and publishes in CI is not proven yet.
Artifact names come from the workflow's `APP_VERSION`, which must be bumped
with the rest. A `release-dry.yml` twin runs the same four jobs without
publishing and without signing secrets (unsigned desktop bundles,
debug-signed test APK); a real release requires the signing secrets
(`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`,
`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) and fails without them.

## 8. Not yet true

- **No desktop code signing.** The MSI is unsigned (SmartScreen warns), the
  DMG is ad-hoc signed and unnotarised (Gatekeeper warns). No certificates or
  notary credentials are in the repo; none should ever be added. The APK is
  the exception: release-signed with the permanent key, cert-checked in CI.
- **No store listings.** No Microsoft Store, Mac App Store, Flathub or Snap
  entry exists. Distribution is a file the user downloads.
- **Updater feed unproven live.** `tauri.conf.json` names a `latest.json`
  endpoint and the release workflow now generates and publishes the feed
  from the bundler's `.sig` files (`docs/ops/updates.md`), but no release
  since that landed has proven it end to end — v0.1.9 predates it, and
  whether the macOS dmg target emits the `.app.tar.gz` updater artifact
  is unknown until a real run.
- **No device proof for the desktop artifacts.** The MSI and DMG have never
  been launched on real Windows/macOS, and the Linux deb/rpm/pacman
  packages have no CI or real-distro install proof yet.
