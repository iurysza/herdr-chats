#!/usr/bin/env node
import { queryTerminal } from "../lib/hc-info.mjs";
import { appendEvent, defaultStoreDir, describeAttachment, parseHcArgs } from "../lib/store.mjs";
import { clipText, parseInboundBotMessage, resolveBot } from "./log-grokbot.mjs";

const realHc = process.argv[2];
const hcArgs = process.argv.slice(3);

const parsed = parseHcArgs(hcArgs);

if (!parsed) process.exit(0);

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
  const toInfo = await queryTerminal(realHc, parsed.target);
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
  queryTerminal(realHc, fromRef),
  queryTerminal(realHc, parsed.target),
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
