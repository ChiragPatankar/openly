#!/bin/bash
# Launch the dev build through Launch Services so macOS treats Electron as the
# app asking for Screen Recording, Accessibility and Microphone access, rather
# than whichever terminal started it. Logs go to the file printed below.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
app="$root/node_modules/electron/dist/Electron.app"
log="${TMPDIR:-/tmp}/openly-dev.log"
if [ ! -d "$app" ]; then
  echo "Electron isn't downloaded. Run: node node_modules/electron/install.js" >&2
  exit 1
fi
# Restart a running dev copy so new permissions and code changes take effect.
binary="$app/Contents/MacOS/Electron $root"
if pgrep -f "^$binary\$" >/dev/null; then
  echo "Restarting the running copy…"
  pkill -f "^$binary\$" || true
  # Wait for the main process and its helpers. A new copy that starts while
  # the old one still holds the single-instance lock quits straight away.
  for _ in $(seq 100); do
    pgrep -f "^$app/Contents/" >/dev/null || break
    sleep 0.1
  done
  pkill -9 -f "^$binary\$" 2>/dev/null || true
  sleep 0.3
fi
: >"$log"
echo "Starting the app. Logs: $log (Ctrl+C here stops following them; quit from the menu bar icon)"
# OPENLY_DEBUG=1 npm run start:mac logs what Openly heard and showed.
open -n -a "$app" --stdout "$log" --stderr "$log" \
  --env "OPENLY_DEBUG=${OPENLY_DEBUG:-0}" --args "$root"
for _ in $(seq 40); do
  pgrep -f "^$binary\$" >/dev/null && break
  sleep 0.1
done
sleep 1.5
if ! pgrep -f "^$binary\$" >/dev/null; then
  echo "The app didn't stay open. Check the log above, or run: npm start" >&2
  cat "$log" >&2
  exit 1
fi
echo "Running. Press Ctrl+Space to open the bar."
exec tail -f "$log"
