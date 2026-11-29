---
description: Defines the canonical domain language for Herdr Chats's shim, instance-scoped participants and thread store.
---

# Herdr Chats context

Herdr Chats separates terminal panes from the coding agent instances running inside them so recycled panes never leak old conversations into new agents. These terms carry one consistent meaning across [architecture.md](./architecture.md), `lib/store.mjs` and `mod/chats/model.js`.

## Model

```mermaid
flowchart LR
  Shim["hc PATH shim"] -->|"logs exit-0 send/put"| Event["Event record"]
  Event -->|"appends to"| Thread["Pair thread (pairId.jsonl)"]
  Thread -->|"connects two"| Participant["Participant (address@fgPid)"]
  Thread -->|"summarized in"| Index["Store index (index.json)"]
```

## Language

**Shim**:
The POSIX shell wrapper at `bin/hc` installed ahead of the real `hc` binary on `PATH`. It passes all subcommands except `send` and `put` straight to `exec` without spawning a subshell.
_Avoid_: proxy, daemon, interceptor

**Participant ID**:
An instance-scoped identifier formatted as `<address>@<fgPid>` when a foreground agent PID is known, `<address>` when no foreground PID is available or `human` when `HC_TERMINAL_ID` is empty.
_Avoid_: agent ID, terminal ID

**Pair ID**:
The symmetric, sanitized filename stem `<participantA>--<participantB>` sorted lexicographically so messages in both directions land in one shared JSONL thread file.
_Avoid_: channel ID, room ID

**Instance isolation**:
The matching rules (`participantMatchesLive()`) that verify a live terminal still hosts the same agent process (PID, normalized program, session ID and non-decreasing turn count) before showing a stored thread as active.
_Avoid_: session pinning, tab filtering

**Store**:
The local directory (`~/.local/state/herdr-chats/` or `$HERDR_CHATS_DIR`) holding `index.json`, `.index.lock` and `threads/<pairId>.jsonl`.
_Avoid_: database, cache

**Synthetic put**:
A standalone `hc put` event that did not merge into a following `hc send` within the 15-second `PUT_MERGE_WINDOW_MS`, rendered as a file/image attachment bubble without repeating `Sent file <name>` text.
_Avoid_: orphan attachment
