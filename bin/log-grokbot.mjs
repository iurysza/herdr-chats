#!/usr/bin/env node
// Logs external bot (Grok Bot, HAL, Seek Deep, ...) <-> bridge conversations in the Herdr Chats store.
//   log-grokbot.mjs out [--bot <name>] [--bridge <ref>] '<json grokbot-send payload>'
//   log-grokbot.mjs in  [--bot <name>] [--bridge <ref>] <task_id> '<text>'
//   log-grokbot.mjs in  [--bot <name>] [--bridge <ref>] '[<bot> task <id>] <text>'
// Only message bodies are stored. Never throws, always exits 0.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HC_GET_TIMEOUT_MS, findRealHc, terminalFromInfo } from "../lib/hc-info.mjs";
import { appendEvent, defaultStoreDir, participantIdFor, readIndex } from "../lib/store.mjs";

const MAX_TEXT = 4000;
const DEFAULT_BRIDGE_REF = "grokbot-bridge";
const DEFAULT_BOT = Object.freeze({ address: "grokbot", name: "Grok Bot", program: "grokbot" });

const KNOWN_BOT_NAMES = new Map([
  ["grokbot", "Grok Bot"],
  ["hal", "HAL"],
  ["seek-deep", "Seek Deep"],
  ["seekdeep", "Seek Deep"],
  ["deepseek", "DeepSeek"],
  ["deep-seek", "DeepSeek"],
  ["wingman", "Wingman"],
]);

const SAFE_BOT_RE = /^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,31}$/;
const INBOUND_TAG_RE = /^\[([a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,31})\s+(task|note)\s+([^\]]+)\]\s*(.*)$/is;

// `proj tell` tags: "[from <sender> task:<id> card:<id>] body" and "[fyi from <sender> card:<id>] body".
const TELL_TAG_RE = /^\[(fyi\s+)?from\s+([^\]\n]+)\]\s*(.*)$/is;
const TAG_FIELD_RE = /^(?:task|card|project|channel|status):/i;
const SCOPED_BOT_RE = /^grokbot[/:](.+)$/i;

// Senders that are local agents or tools, not external bots: Leads, Chief channels, terminals.
const LOCAL_SENDER_RE = /^(?:lead|chief|moshi|hc|human|proj|t\d[0-9a-z]*)$/i;

export const clipText = (s) => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT - 1) + "…" : s);
const str = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

function titleCaseSlug(slug) {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

/** Normalize a bot label (e.g. "HAL", "Seek Deep", "grokbot/hal", "grokbot") into a safe peer descriptor. */
export function resolveBot(raw) {
  const label = str(raw).replace(/\s+/g, " ");
  const clean = (SCOPED_BOT_RE.exec(label)?.[1] ?? label).trim();

  if (!clean || !SAFE_BOT_RE.test(clean)) return { ...DEFAULT_BOT };
  const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

  if (!slug || slug === "grokbot" || slug === "grok-bot" || slug === "human") return { ...DEFAULT_BOT };

  if (slug === DEFAULT_BRIDGE_REF) return { ...DEFAULT_BOT };
  const known = KNOWN_BOT_NAMES.get(slug);
  const name = known || (/[A-Z]/.test(clean) ? clean : titleCaseSlug(slug));
  const address = slug === "seekdeep" ? "seek-deep" : slug === "deep-seek" ? "deepseek" : slug;

  return { address, name, program: `grokbot:${address}` };
}

/** Bot named by a tag, or null when a scoped name ("lead:beta", "vps/t3") is not a bot's. */
function botFromTag(rawTag) {
  if (!SCOPED_BOT_RE.test(rawTag) && /[/:]/.test(rawTag)) return null;

  return resolveBot(rawTag);
}

function parseTellTag(s) {
  const m = TELL_TAG_RE.exec(s);

  if (!m) return null;
  const tokens = m[2].trim().split(/\s+/);
  const firstField = tokens.findIndex((t) => TAG_FIELD_RE.test(t));
  const words = firstField < 0 ? tokens : tokens.slice(0, firstField);
  const sender = words.join(" ");
  const body = m[3].trim();

  if (!sender || !body || !SAFE_BOT_RE.test(sender.replace(SCOPED_BOT_RE, "$1")) || LOCAL_SENDER_RE.test(sender)) return null;

  // Several words are prose ("[from the meeting]") unless they spell a bot we know.
  if (words.length > 1 && !KNOWN_BOT_NAMES.has(words.join("-").toLowerCase())) return null;
  const bot = botFromTag(sender);

  if (!bot) return null;
  const taskId = tokens.find((t) => /^task:./i.test(t))?.slice(5) || null;

  return { bot, kind: m[1] ? "note" : "task", taskId, body };
}

/**
 * Parse a structured inbound bot message:
 *   "[grokbot task t42] body"
 *   "[grokbot/hal task jh1] body"
 *   "[hal task jh1] body"
 *   "[seek-deep note s2] body"
 *   "[from hal task:tsk_1] body" and "[fyi from hal] body" (`proj tell`; `taskId` may be null)
 * Returns null if the text does not start with a structured tag from an external bot.
 */
export function parseInboundBotMessage(rawText) {
  const s = typeof rawText === "string" ? rawText.trim() : "";

  if (!s) return null;
  const m = INBOUND_TAG_RE.exec(s);

  if (!m) return parseTellTag(s);
  const kind = m[2].toLowerCase();
  const taskId = m[3].trim();
  const body = m[4].trim();

  if (!taskId || !body) return null;

  const bot = botFromTag(m[1].trim());

  return bot ? { bot, kind, taskId, body } : null;
}

export function formatOut(payload) {
  const p = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const id = str(p.task_id);
  const head = [id ? `[${id}]` : "", str(p.status), str(p.agent)].filter(Boolean).join(" ");
  const body = str(p.summary) || str(p.task);

  if (head && body) return `${head}: ${body}`;

  return head || body;
}

export function parseCliArgs(argv) {
  const pos = [];
  let bot = null;
  let bridge = null;
  let afterDash = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];

    if (!afterDash && a === "--") {
      afterDash = true;
      continue;
    }

    if (!afterDash && (a === "--bot" || a === "--bridge")) {
      const next = argv[i + 1];

      if (next !== undefined) {
        if (a === "--bot") bot = next;
        else bridge = next;
        i++;
      }

      continue;
    }

    if (!afterDash && a.startsWith("--bot=")) { bot = a.slice(6); continue; }

    if (!afterDash && a.startsWith("--bridge=")) { bridge = a.slice(9); continue; }

    pos.push(a);
  }

  return { pos, bot, bridge };
}

/** Resolve the live bridge terminal (address, fgPid, sessionId, name, program) via `hc get --json`. */
export function resolveBridge(ref, env = process.env) {
  const target = str(ref) || DEFAULT_BRIDGE_REF;
  const fallback = { address: target, fgPid: null, sessionId: null, name: DEFAULT_BRIDGE_REF, program: "pi", cwd: null, turn: null };

  if (env.HERDR_GROKBOT_NO_HC === "1") return fallback;

  try {
    const stdout = execFileSync(findRealHc(env), ["get", "--json", target], {
      encoding: "utf8",
      timeout: HC_GET_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...env, HERDR_CHATS_DISABLE: "1" },
    });

    const info = JSON.parse(stdout);

    if (!info || typeof info !== "object" || !info.address) return fallback;
    const { isShell, ...terminal } = terminalFromInfo(info, DEFAULT_BRIDGE_REF);

    return { ...terminal, program: terminal.program || "pi" };
  } catch {
    return fallback;
  }
}

/** True when a logged message belongs to a task: tagged `[<id>]` or `[... task:<id> ...]`, or by its meta. */
function isAboutTask(rec, taskId) {
  if (rec.meta?.taskId === taskId) return true;
  const tag = typeof rec.text === "string" ? /^\[([^\]\n]*)\]/.exec(rec.text)?.[1] : null;

  return Boolean(tag) && (tag === taskId || tag.split(/\s+/).includes(`task:${taskId}`));
}

/**
 * When a reply names no bot, look up whether a named bot (e.g. HAL, Seek Deep) sent this task
 * to this session, so the reply lands in the same thread.
 */
export function findBotForTask(storeDir, bridgeId, taskId) {
  if (!storeDir || !bridgeId || !taskId) return null;
  const idx = readIndex(storeDir);
  const candidates = [];

  for (const thread of Object.values(idx.threads || {})) {
    if (!thread || (thread.a !== bridgeId && thread.b !== bridgeId)) continue;
    const peerId = thread.a === bridgeId ? thread.b : thread.a;
    const agent = idx.agents?.[peerId];

    if (!agent || typeof agent.program !== "string" || !agent.program.startsWith("grokbot:")) continue;
    candidates.push({ thread, agent });
  }

  candidates.sort((a, b) => (b.thread.lastAt || 0) - (a.thread.lastAt || 0));

  for (const { thread, agent } of candidates) {
    try {
      const raw = fs.readFileSync(path.join(storeDir, "threads", `${thread.id}.jsonl`), "utf8");
      const lines = raw.trim().split("\n");

      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const rec = JSON.parse(lines[i]);

          if (rec.from === agent.id && isAboutTask(rec, taskId)) {
            return { address: agent.address || agent.id, name: agent.name || agent.id, program: agent.program };
          }
        } catch { /* skip bad line */ }
      }
    } catch { /* missing thread file */ }
  }

  return null;
}

function makeEvent(from, to, text, ts) {
  return {
    ts,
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
    kind: "message",
    text: clipText(text),
  };
}

// argv: ["out", json] | ["in", taskId, text] | ["in", "[bot task id] text"] (with optional --bot / --bridge).
export function buildEvent(argv, ts = Date.now(), opts = {}) {
  const { pos, bot: cliBot, bridge: cliBridge } = parseCliArgs(argv);
  const [mode, ...rest] = pos;

  const bridge = opts.bridge || {
    address: str(cliBridge) || DEFAULT_BRIDGE_REF,
    fgPid: null,
    name: DEFAULT_BRIDGE_REF,
    program: "pi",
  };

  const bridgeId = participantIdFor(bridge.address, bridge.fgPid);
  const explicitBot = str(cliBot) || str(opts.bot);

  if (mode === "out") {
    let payload;

    try { payload = JSON.parse(rest[0]); } catch { return null; }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const text = formatOut(payload);

    if (!text) return null;

    const payloadBot = str(payload.bot) || str(payload.to);
    let bot;

    if (explicitBot) bot = resolveBot(explicitBot);
    else if (payloadBot) bot = resolveBot(payloadBot);
    else bot = findBotForTask(opts.storeDir, bridgeId, str(payload.task_id)) || { ...DEFAULT_BOT };

    return makeEvent(bridge, bot, text, ts);
  }

  if (mode === "in") {
    if (rest.length === 1) {
      const tagged = parseInboundBotMessage(rest[0]);

      if (!tagged) return null;
      const bot = explicitBot ? resolveBot(explicitBot) : tagged.bot;

      return makeEvent(bot, bridge, tagged.taskId ? `[${tagged.taskId}] ${tagged.body}` : tagged.body, ts);
    }

    const [taskId, ...t] = rest;
    const rawBody = t.join(" ").trim();

    if (!rawBody) return null;
    const tagged = parseInboundBotMessage(rawBody);

    if (tagged) {
      const bot = explicitBot ? resolveBot(explicitBot) : tagged.bot;
      const id = str(taskId) || tagged.taskId;

      return makeEvent(bot, bridge, id ? `[${id}] ${tagged.body}` : tagged.body, ts);
    }

    const bot = explicitBot ? resolveBot(explicitBot) : { ...DEFAULT_BOT };
    const id = str(taskId);

    return makeEvent(bot, bridge, id ? `[${id}] ${rawBody}` : rawBody, ts);
  }

  return null;
}

function main() {
  // `proj reply` sends through grokbot-send with logging off and logs the reply itself.
  if (process.env.HERDR_CHATS_DISABLE === "1") process.exit(0);

  try {
    const argv = process.argv.slice(2);
    const { pos, bridge: cliBridge, bot: cliBot } = parseCliArgs(argv);
    const mode = pos[0];
    const termId = str(process.env.HC_TERMINAL_ID);
    // On `out`, the caller is typically the bridge pane itself (`HC_TERMINAL_ID`).
    // On `in`, the caller may be outside Herdr or another pane, so default to the named bridge unless overridden.
    const defaultRef = mode === "out" && termId && termId.toLowerCase() !== "human" ? termId : DEFAULT_BRIDGE_REF;
    const bridge = resolveBridge(cliBridge || str(process.env.HERDR_GROKBOT_BRIDGE) || defaultRef, process.env);
    const storeDir = defaultStoreDir();

    const ev = buildEvent(argv, Date.now(), {
      bridge,
      bot: cliBot || process.env.HERDR_GROKBOT_BOT || "",
      storeDir,
    });

    if (ev) appendEvent(storeDir, ev);
  } catch { /* never break the caller */ }

  process.exit(0);
}

let isMain = false;

try { isMain = fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { /* ignore */ }

if (isMain) main();
