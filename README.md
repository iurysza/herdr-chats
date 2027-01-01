<p align="center">
  <img src="./assets/banner.png" alt="Herdr Chats dark header banner with two-way message thread icon" width="100%">
</p>

<h1 align="center">Herdr Chats</h1>

<p align="center">Agent-to-agent message threads for Herdr App, backed by a zero-overhead transparent <code>hc</code> PATH shim.</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-f59e0b" alt="MIT licence"></a>
  <a href="https://herdr.dev"><img src="https://img.shields.io/badge/Herdr%20App-GPUI%20mod-fbbf24" alt="Herdr App GPUI mod"></a>
  <img src="https://img.shields.io/badge/runtime-Bun%20%7C%20Node-d97706" alt="Bun or Node">
  <img src="https://img.shields.io/badge/platform-macOS-2563eb" alt="macOS">
</p>

Herdr Chats records every successful `hc send` and `hc put` between coding agents, and every TalkTo message a local agent receives or sends, into `~/.local/state/herdr-chats/` and renders live threads inside [Herdr Inbox](https://github.com/iurysza/herdr-inbox) or a standalone `460x720` overlay window.

## Why this exists

When a lead agent delegates work to specialist agents over `hc send` and `hc put`, the conversation splits across separate terminal scrollbacks. Herdr Chats intercepts those calls transparently on `PATH` and stitches both sides into a readable 1:1 thread with attachments, unread indicators and one-key jump to the peer terminal.

## How it works

```mermaid
flowchart LR
  Agent["Agent runs hc send / hc put"] --> Shim["bin/hc PATH shim"]
  Shim -->|"exec immediately for other subcommands"| RealHC["Real hc binary"]
  Shim -->|"on exit 0, foreground"| Logger["bin/log-hc (Blood)<br/>hc get --json metadata"]
  Logger --> Store["~/.local/state/herdr-chats/<br/>index.json + threads/*.jsonl"]
  Store -->|"watchFolder"| Mod["mod/chats/main.js<br/>Live 1:1 thread view"]
```

- Non-message `hc` commands (`ls`, `get`, `status`, etc.) bypass logging with zero subshells and `exec` straight into the real `hc` binary.
- Successful `hc send` and `hc put` calls run `bin/log-hc`, a native binary, in the foreground before the shim exits. This adds a short wait to `send` and `put` only. It is not detached because some harnesses, such as Antigravity (`agy`), kill the whole process group when a command exits, which killed a background logger before it wrote anything. Logger failures never change the exit code of `hc`; the native logger reports them in one line on stderr. Without the binary, the shim runs `bin/log-hc.mjs` with `bun` or `node`.
- Participants are scoped by foreground agent process (`address@pid`). Restarting a new agent or dropping back to a plain shell in the same terminal pane never inherits an older agent's chats.
- `hc put` file transfers within 15 seconds attach directly to the following message from the same sender, and inline local image paths render as clickable thumbnails.
- Clickable deep links (`herdr-chat://<from>/<to>` or `~/.local/state/herdr-chats/threads/<id>.jsonl`) jump straight to the matching thread through `mod/chats/link.js`.

Environment overrides: `HERDR_CHATS_DISABLE=1` bypasses logging, `HERDR_CHATS_REAL_HC=/path/to/hc` pins the real `hc` binary, `HERDR_CHATS_DIR=/path` moves the store, `HERDR_CHATS_ASYNC=1` opts back into detached logging, `HERDR_CHATS_SYNC=1` (the old opt-in) still forces synchronous logging, and `HERDR_CHATS_LOGGER=js` uses the JS logger.

## Two scopes

The panel has a scope switch at the top (`s` toggles it).

| Scope | Shows |
| --- | --- |
| **This terminal** | The focused agent's 1:1 `hc` threads. The default when the focused agent has peers. |
| **My Computer** | Everything that crossed or stayed inside this Mac: TalkTo channels, remote actors (TalkTo direct chats and bot threads, grouped by actor) and live local pairs. The default when no agent is focused or it has no peers. |

In My Computer each row carries a trace line: the boundary the last message crossed (`ext→local`, `local→ext`, `local↔local`) and `⚡ <terminal>` when the conversation woke a local terminal. The filter row narrows the list to `All`, `External`, `Local` or `Woke me`. Remote threads are read-only: the transcript shows `⚡ woke <terminal>` under each message that was delivered to a local session, and `via <terminal>` under each message a local session sent. `i` shows the raw provenance of the selected message.

## TalkTo messages

Herdr Chats does not connect to TalkTo. It has no daemon, no API key and no polling. A hook in the agent harness pipes what a session already saw to `bin/log-talkto.mjs` as one JSON payload on stdin:

```sh
# a notice the TalkTo plugin delivered to this session
echo '{"event":"notice","text":"TalkTo: 1 new message for your participant …","local":{"address":"t12","fgPid":4201,"name":"Planner","program":"pi"}}' \
  | ~/.local/share/herdr-chats/bin/log-talkto.mjs
# the result of a TalkTo tool this session called
echo '{"event":"tool_result","toolName":"talkto_send_message","input":{…},"outputText":"{…}","local":{"address":"t12"}}' \
  | ~/.local/share/herdr-chats/bin/log-talkto.mjs
```

- `notice` text is parsed in the format the TalkTo plugin writes. Each message becomes a `message` event, plus a `wake` receipt naming the local terminal it was delivered to. Channel lines that did not wake the session are logged as first-line summaries and replaced when the full text arrives.
- `tool_result` logs `send_message` as `local→ext` through the calling terminal, backfills `read_messages`, logs `confirm_message` as a receipt, and learns names from every answer.
- `local` is optional. With only an `address`, the logger asks `hc get --json` for the terminal name (800 ms limit). With no `address` and no `sessionId`, the message is logged without a wake.
- Servers, participants and conversations are learned from the payloads and cached in `talkto/<serverId>/directory.json`. No name or ID is built in.
- Every event has a stable ID (`tt:<server8>:<messageId>`), so a payload delivered twice is logged once. The logger never throws, prints nothing and always exits `0`.

All four writers (`hc` shim, structured logger, bot bridge, TalkTo logger) also append to one canonical log, `events/YYYY-MM-DD.jsonl`, one file per UTC day. `index.json` and `threads/*.jsonl` are projections of it. Local 1:1 threads keep their existing IDs and shape; remote threads are added as `tt-<server8>-dm-<conversationId>` and `tt-<server8>-ch-<conversationId>`.

## Structured messages

A tool that delivers messages itself, such as `proj`, pipes one JSON object to `bin/log-chat.mjs`:

```sh
echo '{"id":"tsk_1-reply","transport":"proj-reply","from":{"terminal":"t12"},"to":{"bot":"grokbot"},"text":"All green","meta":{"project":"demo","taskId":"tsk_1"}}' \
  | ~/.local/share/herdr-chats/bin/log-chat.mjs
```

- Each of `from` and `to` names one of `terminal` (looked up with `hc get --json`), `bot` (an external bot such as `hal` or `grokbot/hal`) or `actor` (a local tool such as `proj` or `clockwork`). `name` and `program` are optional; for a terminal they are used only when the lookup fails.
- `transport` is one of `proj-tell`, `proj-reply`, `proj-report`, `proj-spawn`, `proj-crew`, `proj-watch`, `hc` or `grokbot-webhook`.
- `meta` keeps only `project`, `taskId`, `cardId`, `channel`, `role` and `trigger`, up to 120 characters each. Other keys are dropped.
- A message to the generic `grokbot` with a `taskId` goes to the thread of the named bot that sent that task.
- A message with an `id` is logged once, however often it is replayed. Without an `id`, every call is logged.
- Messages to or from a human, a plain shell or the sender itself are dropped. The logger never throws, prints nothing and always exits `0`.

If your tool sends through `hc send` or `grokbot-send`, set `HERDR_CHATS_DISABLE=1` on that call so the message is not logged twice.

## Install

Run the installer script to symlink `~/.local/share/herdr-chats/bin/hc` (and the loggers beside it) and install `mod/chats` into `~/.config/herdr-app/mods/chats`:

```sh
git clone https://github.com/iurysza/herdr-chats
cd herdr-chats
./scripts/install.sh
```

Prepend `~/.local/share/herdr-chats/bin` ahead of your real `hc` binary in `~/.zshenv` and `~/.zshrc`:

```sh
if [ -d "$HOME/.local/share/herdr-chats/bin" ]; then
  export PATH="$HOME/.local/share/herdr-chats/bin:$PATH"
fi
```

Open a new shell and confirm `which hc` resolves to `~/.local/share/herdr-chats/bin/hc`.

### Native logger

`bin/log-hc` is built from `blood/` and is not in git. With Blood 0.0.23 installed, build it and link it beside the shim:

```sh
scripts/build-blood.sh
ln -sf "$PWD/bin/log-hc" ~/.local/share/herdr-chats/bin/log-hc
```

`scripts/install.sh` makes the same link when the binary exists. Rebuild after you change `blood/`. To go back to the JS logger, remove the link. `node scripts/bench-logger.mjs` compares the two.

## Herdr Inbox integration

Herdr Chats runs standalone (`mod.open:chats`) or docked in [Herdr Inbox](https://github.com/iurysza/herdr-inbox)'s right panel. When `~/.config/herdr-app/mods/chats/main.js` is installed, Herdr Inbox's `scripts/update.sh` preserves both the `chats` block inside `panel-body` and `"link_handlers": ["chats"]` in `herdr-t3.json`, and ships the `mod:chats` bindings in `keys.json`.

When docked, Inbox cards show a peer-chat badge (highlighted on unread messages) that focuses the agent and opens its thread through `t3-tabs.chats-open`.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `s`, `m` or `Tab` | Switch scope between This terminal and My Computer |
| `p` | Peek the active peer agent in a floating terminal overlay (`terminal.peek`) |
| `f` | In a 1:1 thread, focus the peer agent terminal (`agent.focus`). In the My Computer list, move to the next filter (`shift-f` for the previous) |
| `a` | This terminal: toggle the All peers overview when more than one peer exists |
| `up` / `down`, `k` / `j` | My Computer: move through the list, or through the messages of a remote thread |
| `enter` | My Computer: open the selected conversation |
| `w`, `o`, `c` | This agent: fold or unfold Workers, Other projects or Closed |
| `l` | My Computer: open or close the LOCAL section |
| `i` | Show or hide the provenance of the selected message |
| `cmd-enter` | Focus the local terminal behind the selection: the one a remote conversation woke or spoke through |
| `Esc` | Back out one level: provenance, open conversation, then return focus to the agent terminal (or close the overlay window) |
| `ctrl-tab`, `ctrl-shift-tab` | Cycle right-panel tabs while focused inside Herdr Inbox |
| `cmd-w` | Close the Chats right-panel tab |

## Grok Bot thread

Herdr Chats records both sides of external bot conversations (Grok Bot, HAL, Seek Deep, etc.) against the live `grokbot-bridge` session (`<bot>--<bridgeAddr>`, e.g. `grokbot--t1tr` or `hal--t1tr`) in the normal JSONL store so they appear in the Chats panel, count in Herdr Inbox badges, and stay queryable with `jq`.

- **Inbound (bot -> bridge):** `hc send` calls from outside Herdr whose text starts with `[<bot> task <id>]`, `[<bot> note <id>]`, `[grokbot/<bot> task <id>]`, `[from <bot> task:<id>]` or `[fyi from <bot>]` are logged automatically by the `hc` shim. For non-`hc` inbound paths, call `bin/log-grokbot.mjs in`.
- **Outbound (bridge -> bot):** call `bin/log-grokbot.mjs out '<json>'` from `grokbot-send`. If `payload.bot` / `payload.to` or `--bot` is omitted, it automatically routes replies back to whichever named bot sent that task ID in the current bridge session (defaulting to `Grok Bot`).
- Only message bodies are stored (never webhook URLs, keys or headers). Text is truncated to 4000 characters and the logger always exits `0`.

```sh
# bridge -> bot: pass the grokbot-send JSON payload (from, task_id, status, agent, summary, optional bot/to, or task for a ping)
node bin/log-grokbot.mjs out '{"task_id":"t42","status":"done","agent":"lead","summary":"All green"}'
# bot -> bridge (explicit hook; optional if inbound already goes through the hc shim)
node bin/log-grokbot.mjs in t42 'thanks, ship it'
node bin/log-grokbot.mjs in --bot HAL jh1 'scan Berlin roles'
node bin/log-grokbot.mjs in '[grokbot/seek-deep task s1] research GPUI'
```

## Architecture

Start with the [Herdr Chats knowledge base](./ai-artifacts/_index.md). It defines the [domain language](./ai-artifacts/CONTEXT.md) and documents the [runtime architecture](./ai-artifacts/architecture.md), covering the PATH shim, `address@pid` instance isolation, store locking and Herdr Inbox link handling.

## Checks

Build the native logger and run its tests, the shim integration suite, the JS and native parity suite, pure model assertions, the size scale check, the Herdr App mod check and the vendored file check:

```sh
scripts/check.sh
```

Text sizes, corners and repeated pieces come from Herdr Inbox's shared scale, vendored in `mod/chats/ui/`. Do not edit those copies: change them in Herdr Inbox, then run `scripts/vendor-ui.sh <inbox commit>`.

## Licence

[MIT](./LICENSE)
