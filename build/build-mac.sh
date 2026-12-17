#!/usr/bin/env bash
# Builds Glazecode for macOS, Apple Silicon and Intel. Runs on a Mac (needs ditto, sips, iconutil,
# plutil, codesign and hdiutil, which come with macOS).
#   bash build/build-mac.sh [version]
# Output (in dist/):
#   Glazecode-darwin-arm64-<ver>.dmg   Apple Silicon (M1 and later)
#   Glazecode-darwin-x64-<ver>.dmg     Intel
#
# The app is signed ad hoc, not by an Apple developer account, so macOS asks once before the first
# start (README.md says how to open it).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
brand() { node -p "require('$ROOT/brand.json').$1"; }
VERSION="${1:-$(brand version)}"
VSCODIUM="$(brand vscodiumVersion)"
NAME="$(brand nameShort)"
BUNDLE_ID="com.$(brand publisher).$(brand applicationName)"
CACHE="$ROOT/.cache"
DIST="$ROOT/dist"
mkdir -p "$CACHE" "$DIST"
echo "==> $NAME $VERSION for macOS (base: VSCodium $VSCODIUM)"

# The app icon, made from the 512 px PNG
ICONSET="$CACHE/icon.iconset"
rm -rf "$ICONSET" && mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$ROOT/build/assets/icon_512.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2)); [ $d -le 512 ] && sips -z $d $d "$ROOT/build/assets/icon_512.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
cp "$ROOT/build/assets/icon_512.png" "$ICONSET/icon_512x512@2x.png"
iconutil -c icns "$ICONSET" -o "$ROOT/build/assets/icon.icns"
trap 'rm -f "$ROOT/build/assets/icon.icns"' EXIT

SUMS=()
for ARCH in arm64 x64; do
  # 1. Download VSCodium (cached) and verify its published SHA-256
  ZIP="VSCodium-darwin-$ARCH-$VSCODIUM.zip"
  BASE="https://github.com/VSCodium/vscodium/releases/download/$VSCODIUM"
  if [ ! -f "$CACHE/$ZIP" ]; then
    echo "==> Downloading $ZIP"
    curl -fsSL -A glazecode-build -o "$CACHE/$ZIP.part" "$BASE/$ZIP"
    mv "$CACHE/$ZIP.part" "$CACHE/$ZIP"
  fi
  EXPECTED="$(curl -fsSL -A glazecode-build "$BASE/$ZIP.sha256" | awk '{print tolower($1)}')"
  ACTUAL="$(shasum -a 256 "$CACHE/$ZIP" | awk '{print $1}')"
  if [ "$EXPECTED" != "$ACTUAL" ]; then rm -f "$CACHE/$ZIP"; echo "SHA-256 mismatch for $ZIP" >&2; exit 1; fi
  echo "==> SHA-256 verified ($ACTUAL)"

  # 2. Unpack (ditto keeps the framework symlinks) and rename the app
  STAGE="$DIST/mac-$ARCH"
  rm -rf "$STAGE" && mkdir -p "$STAGE"
  ditto -x -k "$CACHE/$ZIP" "$STAGE"
  SRC="$(find "$STAGE" -maxdepth 1 -name '*.app' | head -1)"
  APP="$STAGE/$NAME.app"
  [ "$SRC" = "$APP" ] || mv "$SRC" "$APP"

  # 3. Rebrand + bundle AI + UI polish, then the names macOS shows
  echo "==> Rebranding ($ARCH)"
  node "$ROOT/build/patch-app.js" "$APP" "$VERSION"
  PLIST="$APP/Contents/Info.plist"
  plutil -replace CFBundleName -string "$NAME" "$PLIST"
  plutil -replace CFBundleDisplayName -string "$NAME" "$PLIST"
  plutil -replace CFBundleIdentifier -string "$BUNDLE_ID" "$PLIST"
  plutil -replace CFBundleShortVersionString -string "$VERSION" "$PLIST"

  # The app looks for its helpers by its own name ("Glazecode Helper (Renderer).app") and closes at once when they
  # are called something else
  for OLD in "$APP/Contents/Frameworks/"*" Helper"*.app; do
    FROM="$(basename "$OLD" .app)"
    TO="$NAME Helper${FROM#* Helper}"
    HELPER="$APP/Contents/Frameworks/$TO.app"
    [ "$FROM" = "$TO" ] || { mv "$OLD" "$HELPER"; mv "$HELPER/Contents/MacOS/$FROM" "$HELPER/Contents/MacOS/$TO"; }
    plutil -replace CFBundleName -string "$TO" "$HELPER/Contents/Info.plist"
    plutil -replace CFBundleExecutable -string "$TO" "$HELPER/Contents/Info.plist"
    plutil -replace CFBundleIdentifier -string "$BUNDLE_ID.helper" "$HELPER/Contents/Info.plist"
  done
  for KIND in "" " (GPU)" " (Plugin)" " (Renderer)"; do
    [ -x "$APP/Contents/Frameworks/$NAME Helper$KIND.app/Contents/MacOS/$NAME Helper$KIND" ] || { echo "Missing: $NAME Helper$KIND" >&2; exit 1; }
  done

  # 4. Sign ad hoc: the files changed, so VSCodium's signature no longer matches, and Apple Silicon
  #    doesn't start apps without a valid signature
  codesign --force --deep --sign - "$APP"
  codesign --verify --deep "$APP"

  # 5. Disk image with the app and a shortcut to Applications
  DMG="$DIST/$NAME-darwin-$ARCH-$VERSION.dmg"
  ln -s /Applications "$STAGE/Applications"
  rm -f "$DMG"
  hdiutil create -volname "$NAME" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
  rm -rf "$STAGE"
  echo "==> $(basename "$DMG")"
  SUMS+=("$(basename "$DMG")")
done

(cd "$DIST" && shasum -a 256 "${SUMS[@]}" > SHA256SUMS-macos.txt)
echo '==> Done'
ls -lh "$DIST"
