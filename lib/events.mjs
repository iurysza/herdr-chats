// Canonical event log: one append-only JSONL file per UTC day, shared by every transport.
// `index.json` and `threads/*.jsonl` are projections of it (see lib/store.mjs).
import fs from "node:fs";
import path from "node:path";

export const MAX_EVENT_TEXT = 4000;

export const TRANSPORTS = Object.freeze([
  "talkto", "hc", "grokbot-webhook",
  "proj-tell", "proj-reply", "proj-report", "proj-spawn", "proj-crew", "proj-watch",
]);

export const META_KEYS = Object.freeze(["project", "taskId", "cardId", "channel", "role", "trigger"]);
export const MAX_META_VALUE = 120;
export const KINDS = Object.freeze(["message", "put", "wake", "confirm", "rename"]);
export const BOUNDARIES = Object.freeze(["ext->local", "local->ext", "local<->local"]);

const str = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const strOrNull = (v) => str(v) || null;

const intOrNull = (v) => {
  const n = Number(v);

  return Number.isInteger(n) && n > 0 ? n : null;
};

export function clipEventText(text, max = MAX_EVENT_TEXT) {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);

  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Only the known routing fields, as short single-line strings. Null when none is set. */
export function sanitizeMeta(meta) {
  if (!meta || typeof meta !== "object") return null;
  const out = {};

  for (const key of META_KEYS) {
    const value = str(meta[key]).replace(/\s+/g, " ");

    if (value) out[key] = clipEventText(value, MAX_META_VALUE);
  }

  return Object.keys(out).length ? out : null;
}

/** First 8 alphanumeric characters of a server ID, used in event and thread IDs. */
export function server8(serverId) {
  return String(serverId || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "unknown";
}

const idPart = (v) => String(v ?? "").trim().replace(/\s+/g, "_");
const fileSafe = (v) => String(v || "unknown").trim().replace(/[^a-zA-Z0-9._-]+/g, "_");

export function talktoMessageEventId(serverId, messageId) {
  return `tt:${server8(serverId)}:${idPart(messageId)}`;
}

/** A message known only by the first line a held-channel summary showed. */
export function talktoHeldEventId(serverId, messageId) {
  return `tt-held:${server8(serverId)}:${idPart(messageId)}`;
}

export function talktoWakeEventId(serverId, messageId, localId) {
  return `tt-wake:${server8(serverId)}:${idPart(messageId)}:${idPart(localId)}`;
}

export function talktoConfirmEventId(serverId, messageId, participantId) {
  return `tt-confirm:${server8(serverId)}:${idPart(messageId)}:${idPart(participantId)}`;
}

/** Thread IDs for remote conversations; the `tt-` prefix cannot collide with `address@pid--address`. */
export function talktoThreadId(serverId, kind, conversationId) {
  return `tt-${server8(serverId)}-${kind === "channel" ? "ch" : "dm"}-${fileSafe(conversationId)}`;
}

export function eventDay(ts) {
  const d = new Date(Number(ts) || Date.now());

  return Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
}

export function eventsDir(storeDir) {
  return path.join(storeDir, "events");
}

export function eventsFileFor(storeDir, observedAt) {
  return path.join(eventsDir(storeDir), `${eventDay(observedAt)}.jsonl`);
}

function actor(v) {
  if (v == null || v === "") return null;

  if (typeof v === "string" || typeof v === "number") return { id: String(v), name: null };

  if (typeof v !== "object") return null;
  const out = { id: strOrNull(v.id), name: strOrNull(v.name) };

  for (const k of ["agentType", "address", "program", "kind"]) if (str(v[k])) out[k] = str(v[k]);

  return out.id || out.name ? out : null;
}

function conversation(v) {
  if (!v || typeof v !== "object") return null;
  const type = v.type === "dm" || v.type === "channel" ? v.type : "local";

  return { type, id: strOrNull(v.id), name: strOrNull(v.name) };
}

function remote(v) {
  if (!v || typeof v !== "object") return null;
  const seq = Number(v.sequence);

  return {
    serverId: strOrNull(v.serverId),
    serverName: strOrNull(v.serverName),
    conversationId: strOrNull(v.conversationId),
    messageId: strOrNull(v.messageId),
    sequence: Number.isFinite(seq) && v.sequence !== null && v.sequence !== "" ? seq : null,
    senderId: strOrNull(v.senderId),
    senderName: strOrNull(v.senderName),
    agentType: strOrNull(v.agentType),
    mentions: Array.isArray(v.mentions) ? v.mentions.map(str).filter(Boolean) : [],
    isUrgent: Boolean(v.isUrgent),
  };
}

function local(v) {
  if (!v || typeof v !== "object") return null;

  const out = {
    address: strOrNull(v.address),
    fgPid: intOrNull(v.fgPid),
    sessionId: strOrNull(v.sessionId) || strOrNull(v.sessionFile),
    name: strOrNull(v.name),
    program: strOrNull(v.program),
    cwd: strOrNull(v.cwd),
  };

  return Object.values(out).some((x) => x !== null) ? out : null;
}

function receipt(v) {
  if (!v || typeof v !== "object") return null;

  return { of: strOrNull(v.of), by: strOrNull(v.by), byName: strOrNull(v.byName), result: strOrNull(v.result) };
}

/** Coerce any writer's input into the canonical event shape. Unknown input fields are dropped. */
export function normalizeEvent(input = {}, now = Date.now()) {
  const observedAt = Number(input.observedAt) || now;
  const ts = Number(input.ts) || observedAt;

  const ev = {
    id: idPart(input.id) || `ev_${ts}_${Math.random().toString(36).slice(2, 8)}`,
    ts,
    observedAt,
    transport: TRANSPORTS.includes(input.transport) ? input.transport : "hc",
    kind: KINDS.includes(input.kind) ? input.kind : "message",
    boundary: BOUNDARIES.includes(input.boundary) ? input.boundary : "local<->local",
    from: actor(input.from),
    to: actor(input.to),
    conversation: conversation(input.conversation),
    remote: remote(input.remote),
    local: local(input.local),
    receipt: receipt(input.receipt),
    text: clipEventText(input.text),
  };

  const meta = sanitizeMeta(input.meta);

  if (meta) ev.meta = meta;

  if (input.partial) ev.partial = true;

  if (input.attachment && typeof input.attachment === "object") ev.attachment = input.attachment;

  if (input.rename && typeof input.rename === "object") {
    ev.rename = {
      participantId: strOrNull(input.rename.participantId),
      previousName: strOrNull(input.rename.previousName),
      name: strOrNull(input.rename.name),
    };
  }

  return ev;
}

const idsFile = (storeDir) => path.join(eventsDir(storeDir), ".ids");

/** True when an event with this stable ID was already appended with `dedupe`. */
export function hasEventId(storeDir, id) {
  if (!id) return false;

  try {
    return `\n${fs.readFileSync(idsFile(storeDir), "utf8")}`.includes(`\n${idPart(id)}\n`);
  } catch {
    return false;
  }
}

/**
 * Append one event. With `dedupe`, an ID seen before is skipped and nothing is written.
 * Callers that also update projections hold the store lock around this.
 */
export function appendCanonicalEvent(storeDir, input, { dedupe = false, now = Date.now() } = {}) {
  const event = normalizeEvent(input, now);
  const file = eventsFileFor(storeDir, event.observedAt);

  if (dedupe && hasEventId(storeDir, event.id)) return { appended: false, event, file };
  fs.mkdirSync(eventsDir(storeDir), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(event)}\n`, "utf8");

  if (dedupe) fs.appendFileSync(idsFile(storeDir), `${event.id}\n`, "utf8");

  return { appended: true, event, file };
}

/** Every event on disk (or one UTC day, `YYYY-MM-DD`), oldest file first. For tests and ad hoc queries. */
export function readEvents(storeDir, day = null) {
  let files = [];

  try {
    files = fs.readdirSync(eventsDir(storeDir)).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
  } catch {
    return [];
  }

  if (day) files = files.filter((f) => f === `${day}.jsonl`);
  const out = [];

  for (const f of files) {
    for (const line of fs.readFileSync(path.join(eventsDir(storeDir), f), "utf8").split("\n")) {
      if (!line.trim()) continue;

      try { out.push(JSON.parse(line)); } catch { /* skip a torn line */ }
    }
  }

  return out;
}
