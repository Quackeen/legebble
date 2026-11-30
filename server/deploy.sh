#!/usr/bin/env bash
# Copy legebble-server (plus the app's shared parsing modules) to the server's folder,
# then rebuild + restart it over SSH. Settings come from server/deploy.env
# (see deploy.env.example); that file is git-ignored.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
[ -f "$HERE/deploy.env" ] && . "$HERE/deploy.env"
: "${DEST:?Set DEST in server/deploy.env: where this machine sees the server folder (e.g. a mounted share)}"
mkdir -p "$DEST/lib" "$DEST/shared" "$DEST/cache" "$DEST/data"
cp "$HERE/server.js" "$HERE/Dockerfile" "$HERE/compose.yml" "$HERE/.env.example" "$HERE/README.md" "$DEST/"
cp "$HERE"/lib/*.js "$DEST/lib/"
for f in text zip inflate books; do cp "$HERE/../src/pkjs/$f.js" "$DEST/shared/"; done
echo "Copied to $DEST"
[ -f "$DEST/.env" ] || echo "Note: create $DEST/.env from .env.example (BOOKS_DIR is required)."
if [ -n "${SSH_HOST:-}" ] && [ -n "${REMOTE_DIR:-}" ] && ssh -o BatchMode=yes -o ConnectTimeout=5 "$SSH_HOST" true 2>/dev/null; then
  ssh "$SSH_HOST" "cd '$REMOTE_DIR' && docker compose up -d --build 2>&1 | tail -5 && sleep 5 && curl -s localhost:\${PORT:-8098}/health; echo"
else
  echo "Now on the server run: cd <server folder> && docker compose up -d --build"
fi
