#!/bin/sh
# Electron's own sandbox can't work inside Flatpak's; zypak (from the Electron base app) bridges the two.
export TMPDIR="${XDG_RUNTIME_DIR}/app/${FLATPAK_ID}"
exec zypak-wrapper /app/glazecode/glazecode "$@"
