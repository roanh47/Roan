# Releasing Roan

`.github/workflows/release.yml` builds every artifact in CI. Nothing here runs on
a developer machine; a tag push is the only trigger, and the result is a GitHub
release with exactly six files.

## The tag

```sh
git tag -a v0.1.10 -m "Roan 0.1.10"
git push origin v0.1.10
```

The workflow fires on any `v*` tag, but publish rejects the run unless the tag is
exactly `v` plus `version` from `src-tauri/tauri.conf.json`. The version lives in
five places that move together in one commit: `package.json`, `web/package.json`,
`src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src/version.ts`, plus
`APP_VERSION` in `.github/workflows/release.yml` (`release-dry.yml` derives it
from the config). `tests/release-assets.test.ts` fails when they disagree.

## Four jobs, six assets

Each job checks out, sets up Node 22, Rust stable (plus `swatinem/rust-cache`),
builds `web/dist/`, proves the UI is bundled (`web/dist/index.html` exists and
`build.devUrl` is unset), builds the daemon sidecar, and runs the platform
bundler. The names below are produced by the workflow and pinned by the release
test; they are not hard-coded per version because `${{ env.APP_VERSION }}` fills
them in.

| Job | Runner | Command | Asset |
| --- | --- | --- | --- |
| `windows` | `windows-latest` | `npx --yes @tauri-apps/cli@^2 build --bundles msi` | `Roan-Windows-<version>-x64.msi` |
| `macos` | `macos-latest` | `npx --yes @tauri-apps/cli@^2 build --target aarch64-apple-darwin --bundles dmg` | `Roan-macOS-<version>-arm64.dmg` |
| `linux` | `ubuntu-22.04` | `npx --yes @tauri-apps/cli@^2 build --bundles appimage,deb,rpm` | `Roan-Linux-<version>-x86_64.AppImage`, `…-x86_64.deb`, `…-x86_64.rpm` |
| `android` | `ubuntu-22.04` | `npx --yes @tauri-apps/cli@^2 init --ci`, `scripts/android-daemon.sh arm64-v8a`, `npx --yes @tauri-apps/cli@^2 android build --apk --ci` | `Roan-Android-<version>.apk` |

Per platform:

- **Windows** — MSI via WiX. A real Windows Installer package: install, upgrade,
  uninstall and repair; per-machine install needs elevation. Unsigned, so
  SmartScreen warns (no Authenticode certificate in this repository).
- **macOS** — Apple Silicon only; a universal binary would roughly double the
  download for Intel Macs nobody targets. Unsigned and not notarised, so
  Gatekeeper needs right-click → Open on first launch.
- **Linux** — one job produces the portable AppImage plus real installers for
  the two package families: `.deb` (Debian/Ubuntu) and `.rpm` (Fedora/SUSE).
  All three are unsigned; the AppImage needs no install, the packages add a menu
  entry and a package-manager uninstall. RPM tooling (`rpm` package) is installed
  in the job.
- **Android** — a release APK signed with the pinned key in CI
  (`apksigner` + fingerprint check against `signing/android-cert-sha256.txt`), so
  a new release installs over the previous one. The APK carries the arm64
  libnode runtime.

## The publish job

`release` waits for all four builds, downloads their artifacts merged into
`release/`, and deletes anything that is not on the explicit allow-list of six
names. A missing expected file fails the job (`if-no-files-found: error` and a
manual existence loop), so a partial release cannot be published. The release
body states the signing situation (importers: desktop unsigned, Android signed).
`tests/release-assets.test.ts` pins the whole chain: one artifact per job, exact
non-glob paths, the six-file allow-list, no strays, and the version agreement.

## Local proof

The AppImage has been built and run locally since 0.0.23. For 0.1.10 the two new
Linux installers were built on this machine (Debian 13, Rust 1.98, Node 22.22.2):

```sh
npm --prefix web run build
npm run build
node scripts/build-sidecar.mjs x86_64-unknown-linux-gnu
npx tauri build --config src-tauri/tauri.desktop.conf.json --bundles deb,rpm
```

Result: `src-tauri/target/release/bundle/deb/Roan_0.1.10_amd64.deb` (47.50 MiB)
and `src-tauri/target/release/bundle/rpm/Roan-0.1.10-1.x86_64.rpm` (47.51 MiB),
each with an updater signature. The MSI and DMG are built and signed only in CI
(and are unsigned for Windows/macOS signing terms as above).

## Requirements for a release

- CI green on `main`, tag matching the config version.
- All four jobs green and exactly six assets on the release.
- The published APK re-downloaded and checked: `versionCode` bumped,
  `versionName` matches, certificate fingerprint equal to the pinned value.
- Device proof is a separate gate (real phone, Windows/macOS launch); see
  `docs/manager/truth.md`.
