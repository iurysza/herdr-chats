<p align="center">
  <img src="./assets/banner.png" alt="Nexus Chats dark header banner with two-way message thread icon" width="100%">
</p>

<h1 align="center">Nexus Chats</h1>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-f59e0b" alt="MIT licence"></a>
  <a href="https://herdr.dev"><img src="https://img.shields.io/badge/Herdr%20App-GPUI%20mod-fbbf24" alt="Herdr App GPUI mod"></a>
  <img src="https://img.shields.io/badge/runtime-Bun%20%7C%20Node-d97706" alt="Bun or Node">
  <img src="https://img.shields.io/badge/platform-macOS-2563eb" alt="macOS">
</p>

## What it is

Nexus Chats adds a live chat panel to [Herdr App](https://herdr.dev) for the messages your coding agents send each other. Every `hc send`, `hc put` and TalkTo message lands in readable 1:1 threads and channels instead of getting buried in terminal scrollback.

It runs docked inside [Nexus UI](https://github.com/iurysza/nexus-ui) or as its own floating window on macOS. Everything stays local in plain JSONL files under `~/.local/state/herdr-chats/`, with no daemon and no database.

<p align="center">
  <img src="./assets/screenshot.png" alt="Nexus Chats docked in Herdr showing a 1:1 agent thread with status updates, an inline image preview, and a file attachment" width="100%">
</p>

## Why I built it

Once you run more than one coding agent in Herdr, they start talking to each other. A lead agent hands off work with `hc send`, and a worker replies or drops a screenshot with `hc put`. Sometimes an external bot or TalkTo channel jumps in too.

Following that conversation across three terminal panes is miserable. Half the exchange sits in one scrollback, the reply is buried in another, and if a worker already exited you lose the context. I wanted a normal chat view where I can read both sides together, open attachments and jump straight to the peer terminal.

## How it works

There are three parts, and they never talk over a socket. They just share a folder on disk:

1. The `hc` shim ([`bin/hc`](./bin/hc)) sits ahead of the real `hc` binary on your `PATH`. Normal commands like `hc ls` or `hc status` exec straight into the real binary with no extra process. When `hc send` or `hc put` succeeds, the shim logs it through the native logger ([`blood/`](./blood/)) or its JS fallback ([`bin/log-hc.mjs`](./bin/log-hc.mjs)).
2. The store (`~/.local/state/herdr-chats/`) holds plain JSONL thread files, a daily event log and an `index.json` summary. Participants are scoped by terminal address and foreground process ID, so starting a fresh agent in the same pane never pulls in an older agent's chats.
3. The Herdr panel ([`mod/nexus-chats/`](./mod/nexus-chats/)) watches that folder and renders live threads, file attachments, unread badges and clickable jumps to peer terminals. You can toggle between the focused agent's 1:1 threads (`This agent`) and everything crossing your Mac (`My Computer`).

## Go deeper

- [Install, shortcuts and usage](./docs/install-and-usage.md): setup script, `PATH` config, native Blood logger build, Nexus UI integration, keyboard shortcuts and environment flags.
- [External integrations](./docs/integrations.md): piping TalkTo hooks, structured CLI messages and external bot threads into the same store.
- [Knowledge base](./ai-artifacts/_index.md): start here for the [domain language](./ai-artifacts/CONTEXT.md) and full [runtime architecture](./ai-artifacts/architecture.md).
- [Scripts](./scripts/): installer ([`install.sh`](./scripts/install.sh)), full check suite ([`check.sh`](./scripts/check.sh)), native logger build ([`build-blood.sh`](./scripts/build-blood.sh)) and benchmarks ([`bench-logger.mjs`](./scripts/bench-logger.mjs)).
- [Licence](./LICENSE): MIT.
