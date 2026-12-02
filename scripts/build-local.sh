#!/bin/bash
# Builds Roan locally on the server: the Linux AppImage first, then the apk.
#
# Meant for a version that may not go to GitHub yet. The files land in
# local/builds and are served through Filebrowser.
#
#   scripts/build-local.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
VERSION="$(node -p "require('./src-tauri/tauri.conf.json').version")"
OUT="$ROOT/local/builds"
mkdir -p "$OUT"

export TAURI_SIGNING_PRIVATE_KEY="$(cat "$HOME/.tauri/roan.key")"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat "$HOME/.tauri/roan-pass.txt")"

echo "== building web"
npm --prefix web ci --no-audit --no-fund >/dev/null
npm --prefix web run build

echo "== building agent"
npm ci --no-audit --no-fund >/dev/null
npm run build | tail -2
node scripts/build-sidecar.mjs x86_64-unknown-linux-gnu

echo "== AppImage"
npx tauri build --config src-tauri/tauri.desktop.conf.json --bundles appimage 2>&1 | tail -20
APPIMG="$(find src-tauri/target/release/bundle/appimage -maxdepth 1 -name '*.AppImage' | head -n 1)"
cp "$APPIMG" "$OUT/Roan-${VERSION}-x86_64.AppImage"
chmod +x "$OUT/Roan-${VERSION}-x86_64.AppImage"
[ -f "$APPIMG.sig" ] && cp "$APPIMG.sig" "$OUT/Roan-${VERSION}-x86_64.AppImage.sig"

echo "== apk"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export NDK_HOME="$(ls -d "$ANDROID_HOME"/ndk/* 2>/dev/null | sort -V | tail -n 1)"
export JAVA_HOME="${JAVA_HOME:-$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")}"
if [ ! -d src-tauri/gen/android ]; then
  npx tauri android init --ci
fi
# The phone is a node: libnode plus the daemon bundle inside, otherwise nothing
# starts on Android and you cannot begin a chain there.
./scripts/android-daemon.sh ${ROAN_ANDROID_ABIS:-arm64-v8a}
npx tauri android build --apk --debug --ci --split-per-abi 2>&1 | tail -20
# One apk per ABI; the phone is arm64 and that is the only one with libnode in it.
APK="$(find src-tauri/gen/android/app/build/outputs/apk -path '*arm64*' -name '*.apk' | head -n 1)"
[ -n "$APK" ] || APK="$(find src-tauri/gen/android/app/build/outputs/apk -name '*.apk' | head -n 1)"
cp "$APK" "$OUT/Roan-${VERSION}-arm64.apk"
[ -f "$APK.sig" ] && cp "$APK.sig" "$OUT/Roan-${VERSION}.apk.sig"

echo
echo "== done"
ls -lh "$OUT"
