---
description: Source-backed runtime architecture of Herdr Chats: hc PATH shim, foreground logger, locked JSONL store, instance isolation and GPUI mod.
---

# Herdr Chats architecture

Herdr Chats splits event capture (`bin/hc`, `blood/`, `bin/log-hc.mjs`, `lib/store.mjs`) from GPUI rendering (`mod/chats/`). Both sides share no runtime process and communicate only through `~/.local/state/herdr-chats/`. See [CONTEXT.md](./CONTEXT.md) for canonical terms.

## Component boundaries

```mermaid
flowchart TB
  subgraph Capture["Shell capture path"]
    HcShim["bin/hc<br/>POSIX shell wrapper"]
    Logger["bin/log-hc.mjs<br/>foreground Bun/Node script"]
    StoreLib["lib/store.mjs<br/>arg parser, lockfile, JSONL + index.json"]
    Chat["bin/log-chat.mjs<br/>stdin payload from proj and other tools"]
    HcInfo["lib/hc-info.mjs<br/>hc get --json -> endpoint fields"]
    TalkTo["bin/log-talkto.mjs + lib/talkto.mjs<br/>stdin payload from a harness hook"]
    Events["lib/events.mjs<br/>canonical event shape, stable IDs"]
  end

  Disk["~/.local/state/herdr-chats/<br/>index.json + threads/*.jsonl"]

  subgraph Viewer["Herdr App GPUI mod"]
    Main["mod/chats/main.js<br/>watchFolder, fgPid probe, LRU image cache"]
    Model["mod/chats/model.js<br/>Pure JS: parseIndex, parseThread, peersForAgent,<br/>computerSections, parseRemoteThread, provenanceRows"]
    Unified["mod/chats/unified.js<br/>Scope bar, My Computer list, remote transcript, inspector"]
    Link["mod/chats/link.js<br/>handleLink -> chats.jump + t3-tabs.chats-open"]
    Focus["mod/chats/panel-focus.js<br/>t3.panelFocus handshake"]
  end

  HcShim -->|"on exit 0"| Logger
  Logger --> HcInfo
  Chat --> HcInfo
  Logger --> StoreLib
  Chat --> StoreLib
  TalkTo --> StoreLib
  StoreLib --> Events
  StoreLib --> Disk
  Disk -->|"watchFolder"| Main
  Main --> Model
  Main --> Unified
  Unified --> Model
  Main --> Focus
  Link --> Model
```

`mod/chats/model.js` imports no `herdr` or `gpui-kit` APIs so `mod/chats/check-chats.cjs` executes it directly in Node.

## Transparent hc shim

`bin/hc` avoids breaking latency-sensitive callers and recursive invocations:

1. Binary discovery checks `HERDR_CHATS_REAL_HC`, then `~/.local/bin/hc`, then `~/.local/share/herdr-core/current/Contents/MacOS/herdr-core`, then scans `PATH` while skipping its own directory.
2. Fast path detects the first non-flag argument in pure shell. Any subcommand other than `send` or `put` (or any call with `HERDR_CHATS_DISABLE=1`) immediately runs `exec "$REAL_HC" "$@"`.
3. Capture path runs `"$REAL_HC" "$@"` first, preserves its exact exit code and runs the logger in the foreground only on exit `0`. The logger is `log-hc` beside the shim (native, built from `blood/`), or `bin/log-hc.mjs` when that is missing or `HERDR_CHATS_LOGGER=js`. It is not detached: Antigravity (`agy`) kills the whole process group when a command exits, which lost every detached log. `HERDR_CHATS_ASYNC=1` opts back into detached logging.
4. Symlink resolution uses `readlink` on `$0` so symlinking `~/.local/share/herdr-chats/bin/hc -> <repo>/bin/hc` locates `bin/log-hc.mjs` reliably.
5. The logger invokes `realHc get --json` with `HERDR_CHATS_DISABLE=1` and a 1500 ms timeout to resolve sender (`HC_TERMINAL_ID`) and target metadata without re-entering the shim.

## Store layout and locking

`lib/store.mjs` writes two structures inside `~/.local/state/herdr-chats/`:

- `threads/<pairId>.jsonl`: append-only JSONL of message and `put` events. Appends happen under the index lock, together with the canonical event, so an ID can be checked and written in one step.
- `index.json`: summary of known participants (`agents`) and thread metadata (`threads` with `count`, `lastAt`, `lastFrom`, `lastPreview`).

Concurrent writers serialize `index.json` updates using an atomic `O_CREAT | O_EXCL` lockfile (`.index.lock`) with 8 ms `Atomics.wait` backoff, an 800 ms wait cap and stale-lock eviction after 5 seconds.

## Native logger

`blood/` is a port of `bin/log-hc.mjs` and the parts of `lib/` it uses. The JS files stay, for the other loggers and as the fallback, so **a change to the store format must be made in both**, and in the Go writer in `nexus` (`internal/adapters/chats_store.go`). `tests/native.test.mjs` fails when the two here drift apart.

- `args`, `terminal`, `bot`, `message`, `index`, `text` and `json` are pure. Only `store` writes files, and only `main` reads the environment and runs `hc`.
- The lock is the existence of `.index.lock`. Do not swap it for `std.sys.Fs.try_lock_path`, which takes an `flock` on a sentinel file that stays: the other writers would read that file as a held lock.
- It differs from the JS logger on purpose in four ways. It removes the lock only if it still owns it. It fails instead of replacing an `index.json` that exists but cannot be read. It replaces an `agents` or `threads` that is an array, where JS loses new entries. It sorts accented letters after `z` in thread names, as the Go writer does.

## Instance isolation

Terminal addresses (`t12`, `t14`) survive after an agent exits to `zsh` or a new agent starts in the same pane. To prevent stale chats from bleeding into fresh sessions:

1. `bin/log-hc.mjs` extracts the live foreground agent PID (ignoring the parent shell PID) and builds `<address>@<fgPid>`.
2. `mod/chats/main.js` probes live foreground PIDs via `hc get --json` (cached 4 seconds per address) and passes them into `peersForAgent()`.
3. `participantMatchesLive()` rejects a stored participant if the live terminal is a plain shell, has a different foreground PID, runs a different normalized harness, carries a different session ID or has a lower turn counter.
4. When a peer exits, the surviving agent keeps the thread visible with the peer's frozen stored name and harness, marked `exited: true`. Focusing the exited shell shows zero active peers.

## This agent sections

`peerRelation()` places each live peer from terminal metadata: `parent`, and the `project` and `project.role` labels. Names and paths are never used.

- **Workers**: spawned by the focused agent, or in the same project with any role but `lead` or `chief`. Seen from a worker, the section also holds its Lead and is titled This project.
- **Other projects**: every other live peer, including bots, Chief and terminals without a `project` label.
- **Closed**: every exited peer, in one flat list, because the store keeps no project for a terminal that is gone.

`peerSections()` leaves empty sections out. An agent with no project and no workers keeps a single Active section. `liveFingerprint()` must include every field `peerRelation()` reads, or cached peers go stale.

## GPUI viewer and Herdr Inbox integration

- `mod/chats/main.js` watches `~/.local/state/herdr-chats/` via `watchFolder()`, reloading `index.json` or the active thread only when relevant paths change and evicting unrelated threads from a 30-thread LRU cache.
- Large threads (>1 MiB) fall back to `tail -n 200`, and `windowMessages()` defaults to the latest 80 messages (`DEFAULT_MSG_WINDOW`).
- Inline image paths and image `hc put` attachments copy or hard-link into Herdr App's `cache/chats` folder (capped at a 64-image LRU) so GPUI renders them safely.
- `mod/chats/link.js` handles Cmd-click on `herdr-chat://<from>/<to>` URLs and `~/.local/state/herdr-chats/threads/<id>.jsonl` paths by writing `chats.jump` and calling `run("t3-tabs.chats-open", {})`.
- Herdr Inbox's `t3-inbox` reads `index.json` and `chats.seen` to display unread peer badges on Inbox cards.

The store also holds two things added for the unified view:

- `events/YYYY-MM-DD.jsonl`: the canonical append-only log, one file per UTC day (`lib/events.mjs`). Every writer appends here: the `hc` shim (`hc:` IDs), the structured logger (`proj:`), the bot bridge (`gb:`) and the TalkTo logger (`tt:`, `tt-held:`, `tt-wake:`, `tt-confirm:`, `tt-rename:`). Each event carries `transport` (`hc`, `grokbot-webhook`, `talkto`, `proj-*`) and `boundary` (`ext->local`, `local->ext`, `local<->local`). `events/.ids` lists the stable IDs already written, so a TalkTo payload delivered twice is logged once. Text is clipped to 4000 characters.
- `talkto/<serverId>/directory.json`: what has been learned about one TalkTo server (its name, participants, conversations, and which participant IDs are this Mac's own).

`index.json` and `threads/*.jsonl` are projections of the log. A local 1:1 thread keeps its pair ID and its `a` / `b` fields. A remote thread has `type: "dm" | "channel"`, no `a` / `b`, and the ID `tt-<server8>-dm-<conversationId>` or `tt-<server8>-ch-<conversationId>`; its thread file holds `message` lines plus the `wake` and `confirm` receipts that name them. Readers that only know 1:1 threads (Herdr Inbox's `t3-inbox/chats.js`) skip entries without `a` / `b`.

## TalkTo capture

Herdr Chats never talks to TalkTo. `bin/log-talkto.mjs` reads one JSON payload on stdin from a harness hook and hands it to `lib/talkto.mjs`:

- `{ event: "notice", text, local }`: the text the TalkTo plugin submitted to a session. `parseNotice` reads it in the plugin's own format (`pi/core/notice.ts`): numbered headings, the `messageId … · conversationId …` line, held channel summaries and rename lines. A heading only counts when its number follows the previous one and the ID line comes right after it, so a message body cannot forge another message. Each message becomes a `message` event and, when `local` names a terminal, a `wake` receipt.
- `{ event: "tool_result", toolName, input, outputText, local }`: a TalkTo tool's answer. `send_message` is logged as `local->ext` through the calling terminal, `read_messages` backfills history without wakes, `confirm_message` becomes a `confirm` receipt, and every answer feeds the directory.

A participant counts as local once something proves it: it was the recipient of a notice, the `self` of a context, the result of `register_participant`, or the sender of a `send_message` made here. The logger does no network, stores no credentials, prints nothing and always exits 0.

## Failure paths and limits

- A wake receipt means "the plugin delivered this message to that session". Whether the agent acted on it is not known, and messages nobody on this Mac received or read are not in the log at all.
- A notice names a sender but not its participant ID. Until a tool result teaches the directory that ID, the event stores the name only.
- If the native logger is missing and neither `bun` nor `node` is on `PATH`, the shim still succeeds and silently skips logging.
- If `hc get --json` fails or times out, the logger falls back to raw terminal addresses so messages are still recorded.
- `scripts/install.sh` copies `mod/chats/` with `rsync` (excluding `gpui-kit.d.ts` and `jsconfig.json`) so local SVGs always resolve even on Herdr App builds that do not load SVGs through symlinks.

## Verification loop

```sh
node --test tests/*.test.mjs
node mod/chats/check-chats.cjs
herdr-app check ~/.config/herdr-app/mods/chats
```
