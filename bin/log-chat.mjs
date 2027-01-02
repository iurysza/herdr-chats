#!/usr/bin/env node
// Structured chat logger. A tool that delivers a message itself (for example `proj tell`) pipes one
// JSON object on stdin and it lands in the herdr-chats store:
//
//   { "id"?: "...", "ts"?: ms, "transport"?: "proj-tell", "kind"?: "message",
//     "from": { "terminal" | "bot" | "actor": "...", "name"?: "...", "program"?: "..." },
//     "to":   { "terminal" | "bot" | "actor": "...", "name"?: "...", "program"?: "..." },
//     "text": "...",
//     "meta"?: { "project"?, "taskId"?, "cardId"?, "channel"?, "role"?, "trigger"? } }
//
// With an `id`, a replay is logged once. It prints nothing, never throws and always exits 0.
import fs from "node:fs";
import tty from "node:tty";
import { findRealHc, queryTerminal } from "../lib/hc-info.mjs";
import { addressOfParticipant, appendEvent, defaultStoreDir, participantIdFor, sanitizeId } from "../lib/store.mjs";
import { clipText, findBotForTask, resolveBot } from "./log-grokbot.mjs";

const str = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const isHuman = (v) => addressOfParticipant(v).toLowerCase() === "human";

function parseTs(v) {
  const n = Number(v) || (typeof v === "string" ? Date.parse(v) : 0);

  return Number.isFinite(n) && n > 0 ? n : Date.now();
}

/** `{ terminal | bot | actor }` -> endpoint fields for the store, or null when it must not be logged. */
async function resolveEndpoint(endpoint, realHc) {
  if (!endpoint || typeof endpoint !== "object") return null;
  const terminal = str(endpoint.terminal);
  const bot = str(endpoint.bot);
  const actor = str(endpoint.actor);
  const ref = terminal || bot || actor;

  if (!ref || isHuman(ref)) return null;

  if (terminal) {
    const live = await queryTerminal(realHc, terminal);

    if (live?.isShell || (live && isHuman(live.address))) return null;

    return live || {
      address: addressOfParticipant(terminal),
      name: str(endpoint.name) || terminal,
      program: str(endpoint.program) || null,
    };
  }

  if (bot) return resolveBot(bot);

  return {
    address: addressOfParticipant(sanitizeId(actor)),
    fgPid: null,
    name: str(endpoint.name) || actor,
    program: str(endpoint.program) || actor,
  };
}

async function main() {
  if (process.env.HERDR_CHATS_DISABLE === "1" || tty.isatty(0)) return;
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  const text = typeof input?.text === "string" ? input.text.trim() : "";

  if (!text) return;

  const realHc = findRealHc(process.env);
  let [from, to] = await Promise.all([resolveEndpoint(input.from, realHc), resolveEndpoint(input.to, realHc)]);

  if (!from || !to) return;

  const storeDir = defaultStoreDir();
  const taskId = str(input.meta?.taskId);

  // A reply addressed to the generic bot goes back to whichever named bot sent the task.
  if (str(input.to.bot) && !str(input.to.terminal) && to.program === "grokbot" && taskId) {
    to = findBotForTask(storeDir, participantIdFor(from.address, from.fgPid), taskId) || to;
  }

  if (!from.address || !to.address || from.address === to.address) return;

  const id = str(input.id);
  appendEvent(
    storeDir,
    {
      id: id || undefined,
      ts: parseTs(input.ts),
      transport: input.transport,
      kind: input.kind === "put" ? "put" : "message",
      fromAddress: from.address,
      fromFgPid: from.fgPid ?? null,
      fromSessionId: from.sessionId ?? null,
      fromName: from.name,
      fromProgram: from.program,
      fromCwd: from.cwd ?? null,
      fromTurn: from.turn ?? null,
      toAddress: to.address,
      toFgPid: to.fgPid ?? null,
      toSessionId: to.sessionId ?? null,
      toName: to.name,
      toProgram: to.program,
      toCwd: to.cwd ?? null,
      toTurn: to.turn ?? null,
      text: clipText(text),
      meta: input.meta,
    },
    { dedupe: Boolean(id) },
  );
}

try {
  await main();
} catch { /* never break the caller */ }

process.exit(0);
