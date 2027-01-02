# Install, shortcuts and usage

This guide covers installing Nexus Chats, building the native Blood logger, docking it in [Nexus UI](https://github.com/iurysza/nexus-ui), keyboard shortcuts and environment flags.

## Install

Run the installer script to symlink `~/.local/share/herdr-chats/bin/hc` (and the loggers beside it) and install `mod/nexus-chats` into `~/.config/herdr-app/mods/nexus-chats`:

```sh
git clone https://github.com/iurysza/nexus-chats
cd nexus-chats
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

`bin/log-hc` is built from [`blood/`](../blood/) and is not committed to git. With Blood 0.0.23 installed, build it and link it beside the shim:

```sh
scripts/build-blood.sh
ln -sf "$PWD/bin/log-hc" ~/.local/share/herdr-chats/bin/log-hc
```

`scripts/install.sh` creates the same link when the binary exists. Rebuild after you change `blood/`. To fall back to the JS logger (`bin/log-hc.mjs` via `bun` or `node`), remove the link or set `HERDR_CHATS_LOGGER=js`. Run `node scripts/bench-logger.mjs` to compare both loggers.

## Nexus UI integration

Nexus Chats runs standalone (`mod.open:nexus-chats`) in a `460x720` overlay window or docked in [Nexus UI](https://github.com/iurysza/nexus-ui)'s right panel. When `~/.config/herdr-app/mods/nexus-chats/main.js` is installed, Nexus UI's `scripts/update.sh` keeps both the `chats` slot inside `panel-body` (`content.mod: "nexus-chats"`) and `"link_handlers": ["nexus-chats"]` in `nexus.json`, and ships the `mod:nexus-chats` bindings in `keys.json`.

When docked, Inbox cards show a peer-chat badge (highlighted on unread messages) that focuses the agent and opens its thread through `nexus-tabs.chats-open`.

Clickable deep links (`herdr-chat://<from>/<to>` or `~/.local/state/herdr-chats/threads/<id>.jsonl`) jump straight to the matching thread through [`mod/nexus-chats/link.js`](../mod/nexus-chats/link.js).

## Two scopes

The panel has a scope switch at the top (`s` or `m` toggles it).

| Scope | Shows |
| --- | --- |
| This agent | The focused agent's 1:1 `hc` threads. Default when the focused agent has peers. |
| My Computer | Everything that crossed or stayed inside this Mac: TalkTo channels, remote actors (TalkTo direct chats and bot threads, grouped by actor) and live local pairs. Default when no agent is focused or it has no peers. |

Each list row shows the name, timestamp and last message. Remote threads are read-only. `Woke <name>` under a message names the terminal it was delivered to; click it to jump there while that terminal is live. Press `i` to inspect the selected message's transport, IDs, terminals and log file.

`hc put` file transfers within 15 seconds attach directly to the following message from the same sender, and inline local image paths render as clickable thumbnails.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `s` or `m` | Switch scope between This agent and My Computer |
| `p` | Peek the active peer agent in a floating terminal overlay (`terminal.peek`) |
| `f` | In a 1:1 thread, focus the peer agent terminal (`agent.focus`) |
| `a` | This agent: toggle the All peers overview when more than one peer exists |
| `up` / `down`, `k` / `j` | My Computer: move through the list, or through the messages of a remote thread |
| `enter` | My Computer: open the selected conversation |
| `w`, `o`, `c` | This agent: fold or unfold Workers, Other projects or Closed |
| `l` | My Computer: open or close the Local section |
| `i` | Show or hide the details of the selected message |
| `cmd-enter` | Focus the local terminal behind the selection (the one a remote conversation woke or spoke through) |
| `Esc` | Back out one level: details, open conversation, then return focus to the agent terminal (or close the overlay window) |
| `ctrl-tab`, `ctrl-shift-tab` | Cycle right-panel tabs while focused inside Nexus UI |
| `cmd-w` | Close the Chats right-panel tab |

## Environment overrides

| Variable | Effect |
| --- | --- |
| `HERDR_CHATS_DISABLE=1` | Bypass logging completely and `exec` the real `hc` binary |
| `HERDR_CHATS_REAL_HC=/path/to/hc` | Pin the real `hc` binary path instead of searching `PATH` |
| `HERDR_CHATS_DIR=/path` | Move the store away from `~/.local/state/herdr-chats/` |
| `HERDR_CHATS_ASYNC=1` | Opt back into detached background logging |
| `HERDR_CHATS_SYNC=1` | Legacy opt-in that forces synchronous foreground logging (now the default) |
| `HERDR_CHATS_LOGGER=js` | Force the JS logger (`bin/log-hc.mjs`) even when `bin/log-hc` is present |

Foreground logging is the default for `hc send` and `hc put` because some harnesses, such as Antigravity (`agy`), kill the whole process group when a command exits, which dropped detached logs before they finished writing. Logger failures never change the exit code of `hc`.

## Checks and vendored UI

Run the full check suite (native logger build and tests, shim integration tests, JS and native parity tests, model assertions, Herdr App mod check, vendored UI drift check and linter):

```sh
./scripts/check.sh
```

Text sizes, corners and shared UI helpers come from Nexus UI and are vendored in [`mod/nexus-chats/ui/`](../mod/nexus-chats/ui/). Do not edit those copies here: change them in Nexus UI, then run `scripts/vendor-ui.sh <nexus-ui commit>`.
