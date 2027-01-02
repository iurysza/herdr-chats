import { run, setShared, shared } from "herdr";
import { JUMP_KEY, parseChatLink } from "./model.js";

/**
 * Handles Cmd-click on `herdr-chat://<from>/<to>` URLs or `~/.local/state/herdr-chats/threads/<id>.jsonl`
 * paths (such as the `Open ↗` link on Pi tidy `hc send` cards).
 */
export function handleLink(click) {
  const parsed = parseChatLink(click?.link);

  if (!parsed) return "pass";

  const now = Date.now();
  const prev = shared(JUMP_KEY);
  setShared(JUMP_KEY, {
    agent: click?.source?.terminal || parsed.from || null,
    threadId: parsed.threadId,
    peer: parsed.to || null,
    n: Math.max(now, Number(prev?.n ?? 0) + 1),
    at: now,
  });

  run("nexus-tabs.chats-open", {});

  return "handled";
}
