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

Herdr Chats records every successful `hc send` and `hc put` between coding agents into `~/.local/state/herdr-chats/` and renders live 1:1 threads inside [Herdr Inbox](https://github.com/iurysza/herdr-inbox) or a standalone `460x720` overlay window.

## Why this exists

When a lead agent delegates work to specialist agents over `hc send` and `hc put`, the conversation splits across separate terminal scrollbacks. Herdr Chats intercepts those calls transparently on `PATH` and stitches both sides into a readable 1:1 thread with attachments, unread indicators and one-key jump to the peer terminal.

## How it works

```mermaid
flowchart LR
  Agent["Agent runs hc send / hc put"] --> Shim["bin/hc PATH shim"]
  Shim -->|"exec immediately for other subcommands"| RealHC["Real hc binary"]
  Shim -->|"on exit 0, foreground"| Logger["bin/log-hc.mjs<br/>hc get --json metadata"]
  Logger --> Store["~/.local/state/herdr-chats/<br/>index.json + threads/*.jsonl"]
  Store -->|"watchFolder"| Mod["mod/chats/main.js<br/>Live 1:1 thread view"]
```

- Non-message `hc` commands (`ls`, `get`, `status`, etc.) bypass logging with zero subshells and `exec` straight into the real `hc` binary.
- Successful `hc send` and `hc put` calls run `bin/log-hc.mjs` (via `bun` or `node`) in the foreground before the shim exits. This adds a short wait to `send` and `put` only. It is not detached because some harnesses, such as Antigravity (`agy`), kill the whole process group when a command exits, which killed a background logger before it wrote anything. Logger failures never change the exit code of `hc`.
- Participants are scoped by foreground agent process (`address@pid`). Restarting a new agent or dropping back to a plain shell in the same terminal pane never inherits an older agent's chats.
- `hc put` file transfers within 15 seconds attach directly to the following message from the same sender, and inline local image paths render as clickable thumbnails.
- Clickable deep links (`herdr-chat://<from>/<to>` or `~/.local/state/herdr-chats/threads/<id>.jsonl`) jump straight to the matching thread through `mod/chats/link.js`.

Environment overrides: `HERDR_CHATS_DISABLE=1` bypasses logging, `HERDR_CHATS_REAL_HC=/path/to/hc` pins the real `hc` binary, `HERDR_CHATS_DIR=/path` moves the store, `HERDR_CHATS_ASYNC=1` opts back into detached logging, and `HERDR_CHATS_SYNC=1` (the old opt-in) still forces synchronous logging.

## Install

Run the installer script to symlink `~/.local/share/herdr-chats/bin/hc` and install `mod/chats` into `~/.config/herdr-app/mods/chats`:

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

## Herdr Inbox integration

Herdr Chats runs standalone (`mod.open:chats`) or docked in [Herdr Inbox](https://github.com/iurysza/herdr-inbox)'s right panel. When `~/.config/herdr-app/mods/chats/main.js` is installed, Herdr Inbox's `scripts/update.sh` preserves both the `chats` block inside `panel-body` and `"link_handlers": ["chats"]` in `herdr-t3.json`, and ships the `mod:chats` bindings in `keys.json`.

When docked, Inbox cards show a peer-chat badge (highlighted on unread messages) that focuses the agent and opens its thread through `t3-tabs.chats-open`.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `p` | Peek the active peer agent in a floating terminal overlay (`terminal.peek`) |
| `f` | Focus the active peer agent terminal (`agent.focus`) |
| `a` | Toggle the All peers overview when more than one peer exists |
| `Esc` | Return focus to the agent terminal (or close overlay window) |
| `ctrl-tab`, `ctrl-shift-tab` | Cycle right-panel tabs while focused inside Herdr Inbox |
| `cmd-w` | Close the Chats right-panel tab |

## Grok Bot thread

Herdr Chats records both sides of external bot conversations (Grok Bot, HAL, Seek Deep, etc.) against the live `grokbot-bridge` session (`<bot>--<bridgeAddr>`, e.g. `grokbot--t1tr` or `hal--t1tr`) in the normal JSONL store so they appear in the Chats panel, count in Herdr Inbox badges, and stay queryable with `jq`.

- **Inbound (bot -> bridge):** `hc send` calls from outside Herdr whose text starts with `[<bot> task <id>]`, `[<bot> note <id>]`, or `[grokbot/<bot> task <id>]` are logged automatically by the `hc` shim. For non-`hc` inbound paths, call `bin/log-grokbot.mjs in`.
- **Outbound (bridge -> bot):** call `bin/log-grokbot.mjs out '<json>'` from `grokbot-send`. If `payload.bot` / `payload.to` or `--bot` is omitted, it automatically routes replies back to whichever named bot sent `[<task_id>]` in the current bridge session (defaulting to `Grok Bot`).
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

Run the shim integration suite, pure model assertions and Herdr App mod check:

```sh
node --test tests/*.test.mjs
node mod/chats/check-chats.cjs
herdr-app check ~/.config/herdr-app/mods/chats
```

## Licence

[MIT](./LICENSE)
