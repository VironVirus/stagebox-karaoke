#!/bin/bash
set -e

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

PORT="${PORT:-3456}"
URL="http://127.0.0.1:${PORT}"

# If server is already running, just open the browser
if curl -s "${URL}/api/health" >/dev/null 2>&1; then
  echo "StageBox Karaoke is already running at ${URL}"
  open "${URL}"
  exit 0
fi

echo "Starting StageBox Karaoke at ${URL} ..."
(sleep 1 && open "${URL}") &
exec node "${DIR}/server.js"
