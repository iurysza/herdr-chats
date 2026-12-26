# Sourced by vendor-ui.sh and check.sh: which herdr-inbox shared files Chats vendors, and where the inbox is.
UI_FILES="tokens.js parts.js button.js color.js tip.js"

find_inbox() {
  for c in "${HERDR_INBOX:-}" "$1/../inbox" "$HOME/dev/personal/tools/herdr/inbox"; do
    [ -n "$c" ] && git -C "$c" rev-parse --git-dir >/dev/null 2>&1 && [ -d "$c/shared" ] && { (cd "$c" && pwd); return 0; }
  done
  return 1
}
