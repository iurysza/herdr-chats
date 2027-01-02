#!/usr/bin/env node
// Passive TalkTo logger. A Pi hook pipes one JSON payload on stdin for each TalkTo notice a session
// receives and each TalkTo tool result it gets; this records it in the herdr-chats store.
//
//   { "event": "notice", "text": "...", "ts"?: ms, "local": { address?, fgPid?, sessionId?, sessionFile?, cwd?, program?, name? } }
//   { "event": "tool_result", "toolName": "talkto_send_message", "input"?: {...}, "outputText": "...", "ts"?: ms, "local": {...} }
//
// It does no network, stores no credentials, never throws and always exits 0.
import fs from "node:fs";
import { defaultStoreDir } from "../lib/store.mjs";
import { handleTalkToPayload } from "../lib/talkto.mjs";

try {
  if (process.env.HERDR_CHATS_DISABLE !== "1") {
    const raw = fs.readFileSync(0, "utf8");

    if (raw.trim()) handleTalkToPayload(defaultStoreDir(), JSON.parse(raw));
  }
} catch { /* never break the caller */ }

process.exit(0);
