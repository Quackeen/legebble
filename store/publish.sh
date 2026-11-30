#!/usr/bin/env bash
# Upload Legebble to the Pebble app store as a DRAFT (not visible until you publish
# it on the store website, or re-run with --is-published).
#   pebble login            # once
#   store/publish.sh        # optional: CATEGORY=<key> store/publish.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# The store requires screenshots. Put the final ones in store/screenshots/; file names must
# start with the platform (emery_..., diorite_..., basalt_..., flint_...).
shopt -s nullglob
shots=(store/screenshots/*.png store/screenshots/*.gif)
if [ ${#shots[@]} -eq 0 ]; then
  echo "No screenshots in store/screenshots/ yet. Add them before publishing." >&2
  exit 1
fi

# The README tells people to pull the server image, so it must be public before release.
# (GitHub: Packages -> legebble-server -> Package settings -> Change visibility -> Public)
code=$(curl -s -o /dev/null -w '%{http_code}' \
  "https://ghcr.io/token?scope=repository:quackeen/legebble-server:pull" || true)
if [ "$code" != "200" ]; then
  echo "The server image ghcr.io/quackeen/legebble-server isn't public yet (HTTP $code)." >&2
  echo "Make it public in its GitHub package settings, then run this again." >&2
  exit 1
fi

pebble build
args=(--non-interactive --pbw build/legebble.pbw
  --name "Legebble"
  --description "$(cat store/description.txt)"
  --release-notes "$(cat store/release-notes.txt)"
  --icon-small store/icon-small.png --icon-large store/icon-large.png
  --screenshots "${shots[@]}")
[ -n "${CATEGORY:-}" ] && args+=(--category "$CATEGORY")
pebble publish "${args[@]}" "$@"
