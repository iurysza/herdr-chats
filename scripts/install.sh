#!/bin/sh
# Install herdr-chats mod (real copy so Herdr loads local SVGs) and hc shim symlink.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
SHIM_DIR="$HOME/.local/share/herdr-chats/bin"

mkdir -p "$SHIM_DIR"
ln -sf "$ROOT/bin/hc" "$SHIM_DIR/hc"
# Loggers sit beside the shim so hooks can call them by a stable path. They import ../lib, which
# Node resolves from the real file, so symlinks are enough.
for f in log-hc.mjs log-chat.mjs log-grokbot.mjs log-talkto.mjs; do
  ln -sf "$ROOT/bin/$f" "$SHIM_DIR/$f"
done
# The native logger, when scripts/build-blood.sh has built it. Without it the shim runs log-hc.mjs.
if [ -x "$ROOT/bin/log-hc" ]; then ln -sf "$ROOT/bin/log-hc" "$SHIM_DIR/log-hc"; else rm -f "$SHIM_DIR/log-hc"; fi
# A linked mod is managed elsewhere (agents2): rsync would follow the link and overwrite that checkout.
if [ -L "$APP_HOME/mods/chats" ]; then
  echo "Left $APP_HOME/mods/chats alone: it links to $(readlink "$APP_HOME/mods/chats")"
else
  mkdir -p "$APP_HOME/mods/chats"
  rsync -a --delete --exclude gpui-kit.d.ts --exclude jsconfig.json "$ROOT/mod/chats/" "$APP_HOME/mods/chats/"
fi

herdr-app check "$APP_HOME/mods/chats"
echo "Installed herdr-chats mod and hc shim."
