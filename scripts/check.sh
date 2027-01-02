#!/bin/sh
# All Chats checks: node tests, the mod's check-*.cjs, herdr-app check, and drift of the vendored ui/ files.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/scripts/ui-files.sh"
mod="$repo/mod/nexus-chats"
fail=0

# Build first, so the shim and parity tests cover the native logger.
if "$repo/scripts/build-blood.sh" >/dev/null; then
  (cd "$repo/blood" && "$("$repo/scripts/build-blood.sh" --compiler)" test) || fail=1
elif "$repo/scripts/build-blood.sh" --compiler >/dev/null 2>&1; then
  echo "FAIL blood build"; fail=1
else
  echo "skip native logger checks (no blood compiler)"
fi

# One file at a time: the loggers give `hc get` 1.5 s at most, which a busy machine misses with every file running at once.
node --test --test-concurrency=1 "$repo"/tests/*.test.mjs || fail=1
for f in "$mod"/check-*.cjs; do node "$f" || fail=1; done

if command -v herdr-app >/dev/null 2>&1; then
  herdr-app check "$mod" || fail=1
else
  echo "skip herdr-app check (herdr-app not on PATH)"
fi

sha=$(cat "$mod/ui/SOURCE")
if ! inbox=$(find_inbox "$repo"); then
  echo "skip ui/ drift check (nexus-ui checkout not found; set NEXUS_UI or HERDR_INBOX)"
elif ! git -C "$inbox" cat-file -e "$sha^{commit}" 2>/dev/null; then
  echo "FAIL ui/SOURCE $sha is not a commit in $inbox (fetch it)"; fail=1
else
  for f in $UI_FILES; do
    git -C "$inbox" show "$sha:shared/$f" | cmp -s - "$mod/ui/$f" || { echo "FAIL ui/$f differs from nexus-ui $sha: edit it there, then scripts/vendor-ui.sh"; fail=1; }
  done
fi

if [ -x "$repo/node_modules/.bin/oxlint" ]; then
  (cd "$repo" && "$repo/node_modules/.bin/oxlint") || fail=1
elif command -v oxlint >/dev/null 2>&1; then
  (cd "$repo" && oxlint) || fail=1
else
  echo "skip oxlint (not installed; run npm install)"
fi

[ "$fail" = 0 ] && echo "all Chats checks passed" || { echo "Chats checks FAILED"; exit 1; }
