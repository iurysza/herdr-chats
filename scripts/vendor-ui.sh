#!/bin/sh
# Vendor nexus-ui's size scale and shared parts into mod/nexus-chats/ui/, from a committed nexus-ui ref (never its working tree).
#   scripts/vendor-ui.sh [<nexus-ui ref>]     default ref: HEAD of the nexus-ui checkout
#   NEXUS_UI=/path/to/nexus-ui (or legacy HERDR_INBOX) overrides where the nexus-ui checkout is.
# Writes mod/nexus-chats/ui/SOURCE with the nexus-ui commit; scripts/check.sh fails when ui/ drifts from it.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/scripts/ui-files.sh"
inbox=$(find_inbox "$repo") || { echo "FAIL nexus-ui checkout not found (set NEXUS_UI or HERDR_INBOX)" >&2; exit 1; }
ref=${1:-HEAD}
sha=$(git -C "$inbox" rev-parse --verify "$ref^{commit}") || { echo "FAIL unknown nexus-ui ref: $ref" >&2; exit 1; }
for f in $UI_FILES; do
  git -C "$inbox" cat-file -e "$sha:shared/$f" || { echo "FAIL $ref has no shared/$f" >&2; exit 1; }
done
mkdir -p "$repo/mod/nexus-chats/ui"
for f in $UI_FILES; do git -C "$inbox" show "$sha:shared/$f" > "$repo/mod/nexus-chats/ui/$f"; done
printf '%s\n' "$sha" > "$repo/mod/nexus-chats/ui/SOURCE"
echo "vendored nexus-ui $(git -C "$inbox" log -1 --format='%h %s' "$sha")"
