---
description: Start here to understand Nexus Chats's domain language, transparent hc shim, instance-scoped threads and Nexus UI integration.
---

# Nexus Chats knowledge base

Nexus Chats captures agent-to-agent `hc send` and `hc put` calls without slowing down `hc` and renders live 1:1 threads inside Herdr App. Start with the [domain language](./CONTEXT.md) when terms such as *Participant ID*, *Pair ID*, *Instance isolation* or *Synthetic put* need exact definitions.

Use the [runtime architecture](./architecture.md) to trace the boundary between the POSIX shell shim (`bin/hc`), the foreground metadata logger (`bin/log-hc`, built from `blood/`), the locked JSONL store (`lib/store.mjs`) and the GPUI viewer (`mod/nexus-chats/`).

## Suggested routes

If you are changing how `hc` arguments are parsed or how the shim discovers the real binary, start with [Transparent hc shim](./architecture.md#transparent-hc-shim) and run `node --test tests/shim.test.mjs`.

If you are fixing stale threads after an agent exits or restarts in the same pane, read [Participant ID and instance isolation](./CONTEXT.md#language) and [Instance isolation](./architecture.md#instance-isolation), then run `node mod/nexus-chats/check-chats.cjs`.

If you are changing deep links or unread badges in Nexus UI, check [Nexus UI integration](./architecture.md#gpui-viewer-and-nexus-ui-integration) and `mod/nexus-chats/link.js`.
