#!/usr/bin/env node
import { execFile } from "node:child_process";
import path from "node:path";
import { appendEvent, defaultStoreDir, describeAttachment, parseHcArgs } from "../lib/store.mjs";
import { clipText, parseInboundBotMessage, resolveBot } from "./log-grokbot.mjs";

const realHc = process.argv[2];
const hcArgs = process.argv.slice(3);

const parsed = parseHcArgs(hcArgs);
if (!parsed) process.exit(0);

const SHELL_NAMES = new Set(["zsh", "bash", "sh", "fish", "nu", "pwsh", "dash", "ksh", "shell"]);

function isPlainShell(info) {
  if (!info || typeof info !== "object") return false;
  if (info.status?.app || info.labels?.["pi.session.file"]) return false;
  if (extractAgentPid(info)) return false;
  const prog = detectProgram(info);
  return !prog || SHELL_NAMES.has(prog);
}

function detectProgram(info) {
  if (!info || typeof info !== "object") return null;
  const raw =
    info.status?.app ||
    (info.labels?.["pi.session.file"] && "pi") ||
    info.foreground?.name ||
    (Array.isArray(info.argv) && info.argv[0] ? path.basename(String(info.argv[0])) : null);
  if (!raw) return null;
  const lower = String(raw).toLowerCase();
  if (lower.includes("claude")) return "claude";
  if (lower.includes("codex")) return "codex";
  if (lower.includes("antigravity") || lower === "agy") return "agy";
  if (lower.includes("cursor")) return "cursor";
  if (lower.includes("opencode")) return "opencode";
  if (lower === "pi") return "pi";
  return lower;
}

function cleanDisplayName(info, fallback) {
  if (!info || typeof info !== "object") return fallback;
  const where = typeof info.labels?.where === "string" ? info.labels.where.trim() : "";
  if (where) {
    const parts = where.split(" / ").map((s) => s.trim()).filter(Boolean);
    const tail = parts[parts.length - 1];
    if (tail) return tail;
  }
  if (typeof info.name === "string" && info.name.trim()) return info.name.trim();
  if (typeof info.title === "string" && info.title.trim()) return info.title.trim();
  return info.address || fallback;
}

function extractSessionId(info) {
  const labels = info?.labels;
  if (!labels || typeof labels !== "object") return null;
  for (const k of ["pi.session.file", "pi.session", "agy.session", "antigravity.session", "claude.session", "codex.session"]) {
    if (typeof labels[k] === "string" && labels[k].trim()) return labels[k].trim();
  }
  return null;
}

function extractAgentPid(info) {
  const fg = Number(info?.foreground?.pid);
  const shellPid = Number(info?.pid);
  if (Number.isInteger(fg) && fg > 0 && fg !== shellPid) return fg;
  return null;
}

function queryTerminal(ref) {
  if (!ref || !realHc) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      realHc,
      ["get", "--json", ref],
      { encoding: "utf8", timeout: 1500, env: { ...process.env, HERDR_CHATS_DISABLE: "1" } },
      (err, stdout) => {
        if (err || !stdout) return resolve(null);
        try {
          const info = JSON.parse(stdout);
          resolve({
            address: info.address || ref,
            fgPid: extractAgentPid(info),
            sessionId: extractSessionId(info),
            name: cleanDisplayName(info, ref),
            program: detectProgram(info),
            isShell: isPlainShell(info),
            cwd: info.foreground?.cwd || info.cwd || null,
            turn: Number.isFinite(Number(info.turn)) ? Number(info.turn) : null,
          });
        } catch {
          resolve(null);
        }
      },
    );
  });
}

const now = Date.now();
const storeDir = defaultStoreDir();
const fromRef = (process.env.HC_TERMINAL_ID || "").trim();

// External sends (no HC_TERMINAL_ID): ignore plain human/script sends, but capture
// structured bot task/note messages (e.g. "[grokbot task id] ...", "[hal task id] ...").
if (!fromRef || fromRef.toLowerCase() === "human") {
  if (parsed.kind !== "message") process.exit(0);
  const envBot = (process.env.HERDR_CHATS_BOT || "").trim();
  const tagged = parseInboundBotMessage(parsed.text);
  if (!tagged && !envBot) process.exit(0);
  const toInfo = await queryTerminal(parsed.target);
  const toAddress = toInfo?.address || parsed.target;
  if (!toAddress || toAddress.toLowerCase() === "human" || toInfo?.isShell) process.exit(0);
  const bot = envBot ? resolveBot(envBot) : tagged.bot;
  const text = tagged
    ? (tagged.taskId ? `[${tagged.taskId}] ${tagged.body}` : tagged.body)
    : parsed.text.trim();
  if (!text) process.exit(0);
  appendEvent(storeDir, {
    ts: now,
    fromAddress: bot.address,
    fromFgPid: null,
    fromName: bot.name,
    fromProgram: bot.program,
    toAddress,
    toFgPid: toInfo?.fgPid ?? null,
    toSessionId: toInfo?.sessionId ?? null,
    toName: toInfo?.name || parsed.target,
    toProgram: toInfo?.program || null,
    toCwd: toInfo?.cwd || null,
    toTurn: toInfo?.turn ?? null,
    kind: "message",
    text: clipText(text),
    attachment: null,
  });
  process.exit(0);
}

const [fromInfo, toInfo] = await Promise.all([
  queryTerminal(fromRef),
  queryTerminal(parsed.target),
]);

// Ignore sends where either endpoint is human, self, or a plain interactive shell.
const fromAddress = fromInfo?.address || fromRef;
const toAddress = toInfo?.address || parsed.target;
if (!toAddress || toAddress.toLowerCase() === "human" || fromAddress === toAddress) process.exit(0);
if (fromInfo?.isShell || toInfo?.isShell) process.exit(0);

const attachment = parsed.kind === "put" ? describeAttachment(parsed.filePath) : null;

appendEvent(storeDir, {
  ts: now,
  fromAddress,
  fromFgPid: fromInfo?.fgPid ?? null,
  fromSessionId: fromInfo?.sessionId ?? null,
  fromName: fromInfo?.name || fromRef,
  fromProgram: fromInfo?.program || null,
  fromCwd: fromInfo?.cwd || null,
  fromTurn: fromInfo?.turn ?? null,
  toAddress,
  toFgPid: toInfo?.fgPid ?? null,
  toSessionId: toInfo?.sessionId ?? null,
  toName: toInfo?.name || parsed.target,
  toProgram: toInfo?.program || null,
  toCwd: toInfo?.cwd || null,
  toTurn: toInfo?.turn ?? null,
  kind: parsed.kind,
  text: parsed.kind === "message" ? parsed.text : "",
  attachment,
});
