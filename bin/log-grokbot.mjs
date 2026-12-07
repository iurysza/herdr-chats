#!/usr/bin/env node
// Logs the Grok Bot <-> grokbot-bridge conversation as one thread in the Herdr Chats store.
//   log-grokbot.mjs out '<json grokbot-send payload>'   bridge -> Grok Bot
//   log-grokbot.mjs in <task_id> '<text>'               Grok Bot -> bridge
// Only message bodies are stored. Never throws, always exits 0.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { appendEvent, defaultStoreDir } from "../lib/store.mjs";

const MAX_TEXT = 4000;
const BRIDGE = { address: "grokbot-bridge", name: "grokbot-bridge", program: "pi" };
const GROK = { address: "grokbot", name: "Grok Bot", program: "grokbot" };

const clip = (s) => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT - 1) + "…" : s);
const str = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

export function formatOut(payload) {
  const p = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const id = str(p.task_id);
  const head = [id ? `[${id}]` : "", str(p.status), str(p.agent)].filter(Boolean).join(" ");
  const body = str(p.summary) || str(p.task);
  if (head && body) return `${head}: ${body}`;
  return head || body;
}

function event(from, to, text, ts) {
  return {
    ts,
    fromAddress: from.address,
    fromName: from.name,
    fromProgram: from.program,
    toAddress: to.address,
    toName: to.name,
    toProgram: to.program,
    kind: "message",
    text: clip(text),
  };
}

// argv: ["out", json] | ["in", taskId, text]. Returns an event or null.
export function buildEvent(argv, ts = Date.now()) {
  const [mode, ...rest] = argv;
  if (mode === "out") {
    let payload;
    try { payload = JSON.parse(rest[0]); } catch { return null; }
    const text = formatOut(payload);
    return text ? event(BRIDGE, GROK, text, ts) : null;
  }
  if (mode === "in") {
    const [taskId, ...t] = rest;
    const body = t.join(" ").trim();
    if (!body) return null;
    const id = str(taskId);
    return event(GROK, BRIDGE, id ? `[${id}] ${body}` : body, ts);
  }
  return null;
}

function main() {
  try {
    const ev = buildEvent(process.argv.slice(2));
    if (ev) appendEvent(defaultStoreDir(), ev);
  } catch { /* never break the caller */ }
  process.exit(0);
}

let isMain = false;
try { isMain = realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { /* ignore */ }
if (isMain) main();
