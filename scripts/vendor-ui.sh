#!/bin/sh
# Vendor herdr-inbox's size scale and shared parts into mod/chats/ui/, from a committed inbox ref (never its working tree).
#   scripts/vendor-ui.sh [<inbox ref>]     default ref: HEAD of the inbox checkout
#   HERDR_INBOX=/path/to/herdr-inbox overrides where the inbox checkout is.
# Writes mod/chats/ui/SOURCE with the inbox commit; scripts/check.sh fails when ui/ drifts from it.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/scripts/ui-files.sh"
inbox=$(find_inbox "$repo") || { echo "FAIL herdr-inbox checkout not found (set HERDR_INBOX)" >&2; exit 1; }
ref=${1:-HEAD}
sha=$(git -C "$inbox" rev-parse --verify "$ref^{commit}") || { echo "FAIL unknown inbox ref: $ref" >&2; exit 1; }
for f in $UI_FILES; do
  git -C "$inbox" cat-file -e "$sha:shared/$f" || { echo "FAIL $ref has no shared/$f" >&2; exit 1; }
done
mkdir -p "$repo/mod/chats/ui"
for f in $UI_FILES; do git -C "$inbox" show "$sha:shared/$f" > "$repo/mod/chats/ui/$f"; done
printf '%s\n' "$sha" > "$repo/mod/chats/ui/SOURCE"
echo "vendored herdr-inbox $(git -C "$inbox" log -1 --format='%h %s' "$sha")"
