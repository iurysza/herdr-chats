#!/bin/sh
# Build the native hc logger.
#   scripts/build-blood.sh [output]     default output: bin/log-hc
#   scripts/build-blood.sh --compiler   print the compiler it uses
# BLOOD_BIN picks the compiler; otherwise the pinned toolchain, then PATH.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
VERSION=0.0.23

blood="${BLOOD_BIN:-$HOME/.blood/toolchains/v$VERSION/blood}"
[ -x "$blood" ] || blood=$(command -v blood) || { echo "build-blood: no blood compiler ($VERSION)" >&2; exit 1; }
if [ "${1:-}" = "--compiler" ]; then echo "$blood"; exit 0; fi

out="${1:-$ROOT/bin/log-hc}"
case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
mkdir -p "$(dirname "$out")"
# Build aside and rename: an hc send may be running the old binary.
tmp="$out.tmp.$$"
trap 'rm -f "$tmp"' EXIT
(cd "$ROOT/blood" && "$blood" build --release -o "$tmp") >&2
mv -f "$tmp" "$out"
echo "$out"
