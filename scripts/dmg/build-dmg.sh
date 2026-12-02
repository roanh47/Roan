#!/bin/bash
# Builds the dmg with a "RUN THIS FIRST" file inside.
#
# Tauri's own dmg bundler puts only the app and a shortcut to Applications in
# the window. That is exactly why an unsigned app on a fresh Mac stays stuck on
# "damaged". This dmg adds a .command file that copies the app, removes the
# quarantine flag and opens it.
#
# Run only on macOS, after `tauri build --bundles app`.
#
#   scripts/dmg/build-dmg.sh 0.0.2
set -euo pipefail

VERSION="${1:-$(node -p "require('./src-tauri/tauri.conf.json').version")}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP="$ROOT/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Roan.app"
STAGE="$ROOT/.dmg-stage"
OUT="$ROOT/local/builds"
NAME="Roan-${VERSION}-arm64"

test -d "$APP" || { echo "no app bundle at $APP; build --bundles app first"; exit 1; }

rm -rf "$STAGE"
mkdir -p "$STAGE" "$OUT"

cp -R "$APP" "$STAGE/Roan.app"
cp "$ROOT/scripts/dmg/RUN THIS FIRST.command" "$STAGE/RUN THIS FIRST.command"
chmod +x "$STAGE/RUN THIS FIRST.command"
ln -s /Applications "$STAGE/Applications"

# The app must still have a valid signature after copying.
codesign --force --deep --sign - "$STAGE/Roan.app"

rm -f "$OUT/$NAME.dmg"
hdiutil create \
  -volname "Roan $VERSION" \
  -srcfolder "$STAGE" \
  -fs HFS+ \
  -format UDZO \
  -ov \
  "$OUT/$NAME.dmg"

rm -rf "$STAGE"
echo "wrote: $OUT/$NAME.dmg"
ls -lh "$OUT/$NAME.dmg"
