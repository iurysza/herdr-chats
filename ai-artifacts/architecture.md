---
description: Source-backed runtime architecture of Herdr Chats: hc PATH shim, foreground logger, locked JSONL store, instance isolation and GPUI mod.
---

# Herdr Chats architecture

Herdr Chats splits event capture (`bin/hc`, `bin/log-hc.mjs`, `lib/store.mjs`) from GPUI rendering (`mod/chats/`). Both sides share no runtime process and communicate only through `~/.local/state/herdr-chats/`. See [CONTEXT.md](./CONTEXT.md) for canonical terms.

## Component boundaries

```mermaid
flowchart TB
  subgraph Capture["Shell capture path"]
    HcShim["bin/hc<br/>POSIX shell wrapper"]
    Logger["bin/log-hc.mjs<br/>foreground Bun/Node script"]
    StoreLib["lib/store.mjs<br/>arg parser, lockfile, JSONL + index.json"]
  end

  Disk["~/.local/state/herdr-chats/<br/>index.json + threads/*.jsonl"]

  subgraph Viewer["Herdr App GPUI mod"]
    Main["mod/chats/main.js<br/>watchFolder, fgPid probe, LRU image cache"]
    Model["mod/chats/model.js<br/>Pure JS: parseIndex, parseThread, peersForAgent"]
    Link["mod/chats/link.js<br/>handleLink -> chats.jump + t3-tabs.chats-open"]
    Focus["mod/chats/panel-focus.js<br/>t3.panelFocus handshake"]
  end

  HcShim -->|"on exit 0"| Logger
  Logger --> StoreLib
  StoreLib --> Disk
  Disk -->|"watchFolder"| Main
  Main --> Model
  Main --> Focus
  Link --> Model
```

`mod/chats/model.js` imports no `herdr` or `gpui-kit` APIs so `mod/chats/check-chats.cjs` executes it directly in Node.

## Transparent hc shim

`bin/hc` avoids breaking latency-sensitive callers and recursive invocations:

1. Binary discovery checks `HERDR_CHATS_REAL_HC`, then `~/.local/bin/hc`, then `~/.local/share/herdr-core/current/Contents/MacOS/herdr-core`, then scans `PATH` while skipping its own directory.
2. Fast path detects the first non-flag argument in pure shell. Any subcommand other than `send` or `put` (or any call with `HERDR_CHATS_DISABLE=1`) immediately runs `exec "$REAL_HC" "$@"`.
3. Capture path runs `"$REAL_HC" "$@"` first, preserves its exact exit code and runs `bin/log-hc.mjs` in the foreground only on exit `0` (about 35 ms). It is not detached: Antigravity (`agy`) kills the whole process group when a command exits, which lost every detached log. `HERDR_CHATS_ASYNC=1` opts back into detached logging.
4. Symlink resolution uses `readlink` on `$0` so symlinking `~/.local/share/herdr-chats/bin/hc -> <repo>/bin/hc` locates `bin/log-hc.mjs` reliably.
5. `bin/log-hc.mjs` invokes `realHc get --json` with `HERDR_CHATS_DISABLE=1` and a 1500 ms timeout to resolve sender (`HC_TERMINAL_ID`) and target metadata without re-entering the shim.

## Store layout and locking

`lib/store.mjs` writes two structures inside `~/.local/state/herdr-chats/`:

- `threads/<pairId>.jsonl`: append-only JSONL of message and `put` events. Appends happen without holding the index lock.
- `index.json`: summary of known participants (`agents`) and thread metadata (`threads` with `count`, `lastAt`, `lastFrom`, `lastPreview`).

Concurrent writers serialize `index.json` updates using an atomic `O_CREAT | O_EXCL` lockfile (`.index.lock`) with 8 ms `Atomics.wait` backoff, an 800 ms wait cap and stale-lock eviction after 5 seconds.

## Instance isolation

Terminal addresses (`t12`, `t14`) survive after an agent exits to `zsh` or a new agent starts in the same pane. To prevent stale chats from bleeding into fresh sessions:

1. `bin/log-hc.mjs` extracts the live foreground agent PID (ignoring the parent shell PID) and builds `<address>@<fgPid>`.
2. `mod/chats/main.js` probes live foreground PIDs via `hc get --json` (cached 4 seconds per address) and passes them into `peersForAgent()`.
3. `participantMatchesLive()` rejects a stored participant if the live terminal is a plain shell, has a different foreground PID, runs a different normalized harness, carries a different session ID or has a lower turn counter.
4. When a peer exits, the surviving agent keeps the thread visible with the peer's frozen stored name and harness, marked `exited: true`. Focusing the exited shell shows zero active peers.

## GPUI viewer and Herdr Inbox integration

- `mod/chats/main.js` watches `~/.local/state/herdr-chats/` via `watchFolder()`, reloading `index.json` or the active thread only when relevant paths change and evicting unrelated threads from a 30-thread LRU cache.
- Large threads (>1 MiB) fall back to `tail -n 200`, and `windowMessages()` defaults to the latest 80 messages (`DEFAULT_MSG_WINDOW`).
- Inline image paths and image `hc put` attachments copy or hard-link into Herdr App's `cache/chats` folder (capped at a 64-image LRU) so GPUI renders them safely.
- `mod/chats/link.js` handles Cmd-click on `herdr-chat://<from>/<to>` URLs and `~/.local/state/herdr-chats/threads/<id>.jsonl` paths by writing `chats.jump` and calling `run("t3-tabs.chats-open", {})`.
- Herdr Inbox's `t3-inbox` reads `index.json` and `chats.seen` to display unread peer badges on Inbox cards.

## Failure paths and limits

- If neither `bun` nor `node` is on `PATH`, the shim still succeeds and silently skips logging.
- If `hc get --json` fails or times out, `log-hc.mjs` falls back to raw terminal addresses so messages are still recorded.
- `scripts/install.sh` copies `mod/chats/` with `rsync` (excluding `gpui-kit.d.ts` and `jsconfig.json`) so local SVGs always resolve even on Herdr App builds that do not load SVGs through symlinks.

## Verification loop

```sh
node --test tests/shim.test.mjs
node mod/chats/check-chats.cjs
herdr-app check ~/.config/herdr-app/mods/chats
```
