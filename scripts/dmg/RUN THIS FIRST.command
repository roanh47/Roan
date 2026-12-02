#!/bin/bash
# RUN THIS FIRST
#
# macOS refuses an app that comes from the internet and is not approved by
# Apple. Without a signature it even calls it "damaged" instead of
# "unidentified developer". This file puts the app in Applications, removes
# that verdict and opens it.
#
# You do not have to type anything. Double-click this file, done.

set -u

APP_NAME="Roan.app"
HERE="$(cd "$(dirname "$0")" && pwd)"
TARGET="/Applications/$APP_NAME"

echo "Installing Roan..."
echo

if [ ! -d "$HERE/$APP_NAME" ]; then
  echo "I do not see $APP_NAME next to this file."
  echo "Open the dmg again and double-click this file from the window."
  echo
  read -r -p "Press enter to close."
  exit 1
fi

# Remove an old version first, otherwise a half-overwritten bundle is left behind.
if [ -d "$TARGET" ]; then
  echo "Replacing the old version in Applications."
  rm -rf "$TARGET" 2>/dev/null || {
    echo "Could not remove the old version. Drag $APP_NAME to Applications yourself, then open it."
    read -r -p "Press enter to close."
    exit 1
  }
fi

if ! cp -R "$HERE/$APP_NAME" "$TARGET"; then
  echo
  echo "Copying to Applications failed."
  echo "Drag $APP_NAME to the Applications folder yourself, then double-click this file again."
  read -r -p "Press enter to close."
  exit 1
fi

# This is the line that removes the "damaged" message.
xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null
codesign --force --deep --sign - "$TARGET" 2>/dev/null

echo "Done. Roan is in Applications and is opening now."
echo "Next time just open it with a double-click."
echo
open "$TARGET"
