# External integrations

Besides the `hc` PATH shim, three other loggers write into `~/.local/state/herdr-chats/`: TalkTo hooks, structured CLI messages and external bot threads.

All four writers append to one canonical daily log, `events/YYYY-MM-DD.jsonl` (UTC). `index.json` and `threads/*.jsonl` are projections of it. Local 1:1 threads keep their `<participantA>--<participantB>` IDs; remote threads use `tt-<server8>-dm-<conversationId>` and `tt-<server8>-ch-<conversationId>`.

## TalkTo messages

Nexus Chats does not connect to TalkTo. It has no daemon, no API key and no polling. A hook in the agent harness pipes what a session already saw to [`bin/log-talkto.mjs`](../bin/log-talkto.mjs) as one JSON payload on stdin:

```sh
# a notice the TalkTo plugin delivered to this session
echo '{"event":"notice","text":"TalkTo: 1 new message for your participant ...","local":{"address":"t12","fgPid":4201,"name":"Planner","program":"pi"}}' \
  | ~/.local/share/herdr-chats/bin/log-talkto.mjs

# the result of a TalkTo tool this session called
echo '{"event":"tool_result","toolName":"talkto_send_message","input":{...},"outputText":"{...}","local":{"address":"t12"}}' \
  | ~/.local/share/herdr-chats/bin/log-talkto.mjs
```

- `notice` text is parsed in the format the TalkTo plugin writes. Each message becomes a `message` event plus a `wake` receipt naming the local terminal it was delivered to. Channel lines that did not wake the session are logged as first-line summaries and replaced when the full text arrives.
- `tool_result` logs `send_message` as `local->ext` through the calling terminal, backfills `read_messages`, logs `confirm_message` as a receipt and learns names from every answer.
- `local` is optional. With only an `address`, the logger asks `hc get --json` for the terminal name (800 ms limit). With no `address` and no `sessionId`, the message is logged without a wake.
- Servers, participants and conversations are learned from payloads and cached in `talkto/<serverId>/directory.json`. No name or ID is built in.
- Every event has a stable ID (`tt:<server8>:<messageId>`), so a payload delivered twice is logged once. The logger never throws, prints nothing and always exits `0`.

## Structured messages

A tool that delivers messages itself, such as a project CLI, pipes one JSON object to [`bin/log-chat.mjs`](../bin/log-chat.mjs):

```sh
echo '{"id":"tsk_1-reply","transport":"proj-reply","from":{"terminal":"t12"},"to":{"bot":"grokbot"},"text":"All green","meta":{"project":"demo","taskId":"tsk_1"}}' \
  | ~/.local/share/herdr-chats/bin/log-chat.mjs
```

- Each of `from` and `to` names one of `terminal` (looked up with `hc get --json`), `bot` (an external bot such as `hal` or `grokbot/hal`) or `actor` (a local tool such as `clockwork`). `name` and `program` are optional; for a terminal they are used only when the lookup fails.
- `transport` is one of `proj-tell`, `proj-reply`, `proj-report`, `proj-spawn`, `proj-crew`, `proj-watch`, `hc` or `grokbot-webhook`.
- `meta` keeps only `project`, `taskId`, `cardId`, `channel`, `role` and `trigger`, up to 120 characters each. Other keys are dropped.
- A message to the generic `grokbot` with a `taskId` routes to the thread of the named bot that sent that task.
- A message with an `id` is logged once, however often it is replayed. Without an `id`, every call is logged.
- Messages to or from a human, a plain shell or the sender itself are dropped. The logger never throws, prints nothing and always exits `0`.

If your tool sends through `hc send` or `grokbot-send`, set `HERDR_CHATS_DISABLE=1` on that call so the message is not logged twice.

## Grok Bot and external bot threads

Nexus Chats records both sides of external bot conversations (Grok Bot, HAL, Seek Deep and similar bots) against the live `grokbot-bridge` session (`<bot>--<bridgeAddr>`, for example `grokbot--t1tr` or `hal--t1tr`) in the normal JSONL store. They show up in the Chats panel, count in Nexus UI badges and stay queryable with `jq`.

- Inbound (bot -> bridge): `hc send` calls from outside Herdr whose text starts with `[<bot> task <id>]`, `[<bot> note <id>]`, `[grokbot/<bot> task <id>]`, `[from <bot> task:<id>]` or `[fyi from <bot>]` are logged automatically by the `hc` shim. For non-`hc` inbound paths, call `bin/log-grokbot.mjs in`.
- Outbound (bridge -> bot): call `bin/log-grokbot.mjs out '<json>'` from `grokbot-send`. If `payload.bot`, `payload.to` and `--bot` are omitted, it routes replies back to whichever named bot sent that task ID in the current bridge session (defaulting to `Grok Bot`).
- Only message bodies are stored (never webhook URLs, keys or headers). Text is truncated to 4000 characters and the logger always exits `0`.

```sh
# bridge -> bot: pass the grokbot-send JSON payload
node bin/log-grokbot.mjs out '{"task_id":"t42","status":"done","agent":"lead","summary":"All green"}'

# bot -> bridge (explicit hook; optional if inbound already goes through the hc shim)
node bin/log-grokbot.mjs in t42 'thanks, ship it'
node bin/log-grokbot.mjs in --bot HAL jh1 'scan Berlin roles'
node bin/log-grokbot.mjs in '[grokbot/seek-deep task s1] research GPUI'
```
