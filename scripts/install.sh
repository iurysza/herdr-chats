#!/bin/sh
# Install nexus-chats mod (real copy so Herdr loads local SVGs) and hc shim symlink.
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
# A linked mod is managed elsewhere (agent-workspace): rsync would follow the link and overwrite that checkout.
if [ -L "$APP_HOME/mods/nexus-chats" ]; then
  echo "Left $APP_HOME/mods/nexus-chats alone: it links to $(readlink "$APP_HOME/mods/nexus-chats")"
else
  mkdir -p "$APP_HOME/mods/nexus-chats"
  rsync -a --delete --exclude gpui-kit.d.ts --exclude jsconfig.json "$ROOT/mod/nexus-chats/" "$APP_HOME/mods/nexus-chats/"
fi

herdr-app check "$APP_HOME/mods/nexus-chats"
echo "Installed nexus-chats mod and hc shim."
