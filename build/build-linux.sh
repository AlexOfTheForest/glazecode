#!/usr/bin/env bash
# Builds Glazecode for Linux x64.
#   bash build/build-linux.sh [version]
# Output (in dist/):
#   Glazecode-linux-x64-<ver>.tar.gz   unpack anywhere and run ./Glazecode/glazecode
#   glazecode_<ver>_amd64.deb          for Ubuntu, Debian, Mint and similar (needs dpkg-deb)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
brand() { node -p "require('$ROOT/brand.json').$1"; }
VERSION="${1:-$(brand version)}"
VSCODIUM="$(brand vscodiumVersion)"
NAME="$(brand nameShort)"
APP="$(brand applicationName)"
REPO="$(brand githubRepo)"
CACHE="$ROOT/.cache"
DIST="$ROOT/dist"
mkdir -p "$CACHE" "$DIST"
echo "==> $NAME $VERSION for Linux (base: VSCodium $VSCODIUM)"

# 1. Download VSCodium (cached) and verify its published SHA-256
TGZ="VSCodium-linux-x64-$VSCODIUM.tar.gz"
BASE="https://github.com/VSCodium/vscodium/releases/download/$VSCODIUM"
if [ ! -f "$CACHE/$TGZ" ]; then
  echo "==> Downloading $TGZ"
  curl -fsSL -A glazecode-build -o "$CACHE/$TGZ.part" "$BASE/$TGZ"
  mv "$CACHE/$TGZ.part" "$CACHE/$TGZ"
fi
EXPECTED="$(curl -fsSL -A glazecode-build "$BASE/$TGZ.sha256" | awk '{print tolower($1)}')"
ACTUAL="$(sha256sum "$CACHE/$TGZ" | awk '{print $1}')"
if [ "$EXPECTED" != "$ACTUAL" ]; then rm -f "$CACHE/$TGZ"; echo "SHA-256 mismatch for $TGZ" >&2; exit 1; fi
echo "==> SHA-256 verified ($ACTUAL)"

# 2. Extract to dist/linux/Glazecode
STAGE="$DIST/linux/$NAME"
rm -rf "$DIST/linux"
mkdir -p "$STAGE"
tar -xzf "$CACHE/$TGZ" -C "$STAGE"

# 3. Rebrand + bundle AI + UI polish
echo '==> Rebranding'
node "$ROOT/build/patch-app.js" "$STAGE" "$VERSION"

# 4. tar.gz
TAR="$DIST/$NAME-linux-x64-$VERSION.tar.gz"
tar -czf "$TAR" -C "$DIST/linux" "$NAME"
echo "==> $(basename "$TAR")"

# 5. .deb: the app in /usr/share/glazecode, a command, a menu entry and an icon
PKG="$DIST/linux/deb"
mkdir -p "$PKG/DEBIAN" "$PKG/usr/share" "$PKG/usr/bin" "$PKG/usr/share/applications" "$PKG/usr/share/pixmaps"
cp -a "$STAGE" "$PKG/usr/share/$APP"
ln -s "/usr/share/$APP/bin/$APP" "$PKG/usr/bin/$APP"
cp "$ROOT/build/assets/icon_512.png" "$PKG/usr/share/pixmaps/$APP.png"
cat > "$PKG/usr/share/applications/$APP.desktop" <<EOF
[Desktop Entry]
Name=$NAME
Comment=AI code editor that runs with your own model
GenericName=Text Editor
Exec=/usr/share/$APP/$APP %F
Icon=$APP
Type=Application
StartupNotify=false
StartupWMClass=$NAME
Categories=TextEditor;Development;IDE;
MimeType=text/plain;inode/directory;
Actions=new-empty-window;
Keywords=$APP;code;editor;ai;

[Desktop Action new-empty-window]
Name=New Empty Window
Exec=/usr/share/$APP/$APP --new-window %F
Icon=$APP
EOF
SIZE="$(du -sk "$PKG/usr" | cut -f1)"
cat > "$PKG/DEBIAN/control" <<EOF
Package: $APP
Version: $VERSION
Section: devel
Priority: optional
Architecture: amd64
Installed-Size: $SIZE
Maintainer: $NAME contributors <https://github.com/$REPO>
Homepage: https://github.com/$REPO
Depends: libnss3, libgtk-3-0 | libgtk-3-0t64, libxkbfile1, libsecret-1-0, libgbm1, libasound2 | libasound2t64, libxss1 | libxss1t64, libdrm2, xdg-utils
Description: AI code editor that runs with your own model
 $NAME is a free code editor with a built-in AI that works with a model on
 your own computer (Ollama) or a provider you choose. Based on VSCodium.
EOF
# Electron's sandbox helper must belong to root and be setuid
cat > "$PKG/DEBIAN/postinst" <<EOF
#!/bin/sh
set -e
chmod 4755 /usr/share/$APP/chrome-sandbox 2>/dev/null || true
update-desktop-database -q /usr/share/applications 2>/dev/null || true
EOF
chmod 755 "$PKG/DEBIAN/postinst"
DEB="$DIST/${APP}_${VERSION}_amd64.deb"
dpkg-deb --root-owner-group --build "$PKG" "$DEB" >/dev/null
echo "==> $(basename "$DEB")"

# 6. Checksums
(cd "$DIST" && sha256sum "$(basename "$TAR")" "$(basename "$DEB")" > SHA256SUMS-linux.txt)
rm -rf "$DIST/linux"
echo '==> Done'
ls -lh "$DIST"
