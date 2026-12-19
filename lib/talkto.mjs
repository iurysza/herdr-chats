// TalkTo side of herdr-chats: parse what the talkto-plugin shows a Pi session (notices) and what its
// tools return, learn every server, participant and conversation from those payloads, and log them.
// Nothing here knows a server, participant or agent name in advance, and nothing here does network.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  clipEventText,
  hasEventId,
  server8,
  talktoConfirmEventId,
  talktoHeldEventId,
  talktoMessageEventId,
  talktoWakeEventId,
} from "./events.mjs";
import { appendTalkToEvent, participantIdFor, withIndexLock } from "./store.mjs";

const str = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);
const fileSafe = (v) => String(v || "unknown").trim().replace(/[^a-zA-Z0-9._-]+/g, "_");

// ---------------------------------------------------------------------------------------------
// Directory: what we have learned about one server, cached in <store>/talkto/<serverId>/directory.json
// ---------------------------------------------------------------------------------------------

export function directoryPath(storeDir, serverId) {
  return path.join(storeDir, "talkto", fileSafe(serverId), "directory.json");
}

export function emptyDirectory(serverId) {
  return { version: 1, serverId: str(serverId) || null, serverName: null, updatedAt: 0, selfIds: [], participants: {}, conversations: {} };
}

export function readDirectory(storeDir, serverId) {
  const fresh = emptyDirectory(serverId);
  try {
    const parsed = JSON.parse(fs.readFileSync(directoryPath(storeDir, serverId), "utf8"));
    if (!isObj(parsed)) return fresh;
    return {
      ...fresh,
      serverName: str(parsed.serverName) || null,
      updatedAt: Number(parsed.updatedAt) || 0,
      selfIds: arr(parsed.selfIds).map(str).filter(Boolean),
      participants: isObj(parsed.participants) ? parsed.participants : {},
      conversations: isObj(parsed.conversations) ? parsed.conversations : {},
    };
  } catch {
    return fresh;
  }
}

export function writeDirectory(storeDir, dir, now = Date.now()) {
  if (!dir?.serverId) return;
  const file = directoryPath(storeDir, dir.serverId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmp, JSON.stringify({ ...dir, updatedAt: now }, null, 1), "utf8");
  fs.renameSync(tmp, file);
}

/** Read, change and write one server's directory under the store lock. */
export function updateDirectory(storeDir, serverId, fn) {
  if (!str(serverId)) return null;
  return withIndexLock(storeDir, () => {
    const dir = readDirectory(storeDir, serverId);
    const before = JSON.stringify(dir);
    fn(dir);
    if (JSON.stringify(dir) !== before) writeDirectory(storeDir, dir);
    return dir;
  });
}

export function learnParticipant(dir, p) {
  const id = str(p?.id);
  if (!id) return null;
  const prev = dir.participants[id] || { id, name: null, agentType: null };
  const name = str(p.name) || prev.name;
  const next = { ...prev, id, name, agentType: str(p.agentType) || prev.agentType || null };
  if (str(p.kind)) next.kind = str(p.kind);
  if (prev.name && name && prev.name !== name) {
    next.previousNames = [...new Set([...(prev.previousNames || []), prev.name])].slice(-8);
  }
  dir.participants[id] = next;
  return next;
}

export function learnConversation(dir, c) {
  const id = str(c?.id);
  if (!id) return null;
  const prev = dir.conversations[id] || { id, kind: null, name: null, participantIds: [] };
  const rawKind = str(c.kind);
  const name = str(c.name).replace(/^#/, "") || prev.name || null;
  // Same rule as the plugin: without a kind, a named conversation is a channel.
  const kind = rawKind === "channel" ? "channel"
    : rawKind === "direct" || rawKind === "dm" ? "dm"
      : prev.kind || (name ? "channel" : null);
  const participantIds = arr(c.participantIds).map(str).filter(Boolean);
  const next = { ...prev, id, kind, name, participantIds: participantIds.length ? participantIds : prev.participantIds || [] };
  if (typeof c.isGeneral === "boolean") next.isGeneral = c.isGeneral;
  dir.conversations[id] = next;
  return next;
}

export function learnSelf(dir, participantId) {
  const id = str(participantId);
  if (id && !dir.selfIds.includes(id)) dir.selfIds.push(id);
}

export function findParticipantByName(dir, name, agentType = null) {
  const want = str(name).toLowerCase();
  if (!want) return null;
  const hits = Object.values(dir.participants).filter((p) => str(p?.name).toLowerCase() === want);
  if (agentType) {
    const typed = hits.find((p) => p.agentType === agentType);
    if (typed) return typed;
  }
  return hits.length === 1 || (hits.length > 1 && !agentType) ? hits[0] : null;
}

const pageItems = (v) => (Array.isArray(v) ? v : isObj(v) ? arr(v.items) : []);

function learnThing(dir, v) {
  if (!isObj(v)) return;
  if (typeof v.generalConversationId === "string" && str(v.name) && str(v.id) === dir.serverId) {
    dir.serverName = str(v.name);
  } else if (typeof v.agentType === "string") {
    learnParticipant(dir, v);
  } else if (v.kind === "channel" || v.kind === "direct") {
    learnConversation(dir, v);
  }
}

/** Learn everything a TalkTo answer describes about `dir.serverId`. Shape-driven; unknown fields are ignored. */
export function learnEnvelope(dir, envelope) {
  if (!isObj(envelope)) return;
  const included = isObj(envelope.included) ? envelope.included : {};
  for (const p of arr(included.participants)) learnParticipant(dir, p);
  for (const c of arr(included.conversations)) learnConversation(dir, c);
  const walk = (data, depth) => {
    if (!isObj(data) || depth > 2) return;
    learnThing(dir, data);
    if (isObj(data.server)) learnThing(dir, data.server);
    if (isObj(data.self)) { learnParticipant(dir, data.self); learnSelf(dir, data.self.id); }
    for (const key of ["participants", "channels", "directChats", "items"]) {
      for (const item of pageItems(data[key])) learnThing(dir, item);
    }
    if (isObj(data.general?.conversation)) learnConversation(dir, data.general.conversation);
    for (const key of ["item", "participant", "conversation", "context"]) walk(data[key], depth + 1);
  };
  walk(envelope.data, 0);
}

// ---------------------------------------------------------------------------------------------
// Notices: the text talkto-plugin `core/notice.ts` submits to a session
// ---------------------------------------------------------------------------------------------

const RECIPIENT_RE = /^TalkTo: .* for your participant (\S+) on server ([^\s.,]+)/;
const ALSO_RE = /^Also, .* that did not @mention you \(participant (\S+), server ([^\s)]+)\):$/;
const HEADING_RE = /^\[(\d+)\] (URGENT )?(.*?) · from (.*) · (\d{4}-\d{2}-\d{2}T\S+)$/;
const IDS_RE = /^messageId (\S+) · conversationId (\S+)$/;
const TALLY_RE = /^(.+?) · \d+ messages? from .* · conversationId (\S+)$/;
const HELD_RE = /^- (.+?): (.*) · messageId (\S+)$/;
const RENAME_RE = /^- (.+?)( \(you\))? is now (.+?)(?: \(renamed itself\)| \(renamed by .*\))? · participantId (\S+)$/;
const CUT_RE = /\n\[cut at \d+ characters\]\nRead the rest with read_messages around messageId \S+\.$/;
const BODY_END_RES = [
  /^Not shown here \(read them with read_messages\):$/,
  /^\d+ more messages arrived; read the conversations above with read_messages\.$/,
  /^\d+ older messages? did not fit the plugin's queue;/,
  /^Reply with send_message \(same serverId and participantId;/,
  /^Also, \d+ channel messages? that did not @mention you/,
  /^Tell your person: a TalkTo plugin update is available/,
  /^TalkTo: /,
  /^---$/,
];

/** "#general" | "direct chat with planner" | "a direct chat" | "conversation <id>", as notice.ts writes it. */
export function parseWhere(where) {
  const w = str(where);
  if (w.startsWith("#")) return { kind: "channel", name: w.slice(1), peerName: null };
  const dm = /^direct chat with (.+)$/.exec(w);
  if (dm) return { kind: "dm", name: null, peerName: dm[1] };
  if (w === "a direct chat") return { kind: "dm", name: null, peerName: null };
  return { kind: null, name: null, peerName: null };
}

/** "planner (codex)" | "participant <id>" | "planner". */
export function parseFrom(from) {
  const f = str(from);
  const byId = /^participant (\S+)$/.exec(f);
  if (byId) return { id: byId[1], name: null, agentType: null };
  const typed = /^(.*) \(([^()]*)\)$/.exec(f);
  if (typed && typed[1]) return { id: null, name: typed[1], agentType: typed[2] || null };
  return { id: null, name: f || null, agentType: null };
}

/**
 * Parse one notice (queued, urgent, held summary, or several joined) into sections per recipient.
 * Each section: `{ participantId, serverId, messages[], held[], renames[] }`.
 * Body text is untrusted; a heading only counts when its number follows the previous one and the
 * `messageId … · conversationId …` line comes right after it.
 */
export function parseNotice(text) {
  const lines = String(text || "").split(/\r?\n/);
  const sections = [];
  let section = null;
  let message = null;
  let expected = 1;
  let inRenames = false;
  let tally = null;

  const open = (participantId, serverId) => {
    section = sections.find((s) => s.participantId === participantId && s.serverId === serverId);
    if (!section) {
      section = { participantId, serverId, messages: [], held: [], renames: [] };
      sections.push(section);
    }
  };
  const closeMessage = () => {
    if (!message) return;
    let body = message.lines.join("\n").replace(/\n+$/, "");
    const cut = CUT_RE.test(body);
    if (cut) body = body.replace(CUT_RE, "");
    const { lines: _drop, ...rest } = message;
    section.messages.push({ ...rest, body, cut });
    message = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const head = RECIPIENT_RE.exec(line) || ALSO_RE.exec(line);
    if (head) {
      closeMessage();
      open(head[1], head[2]);
      expected = 1;
      inRenames = false;
      tally = null;
      continue;
    }
    if (!section) continue;

    const heading = HEADING_RE.exec(line);
    const ids = heading ? IDS_RE.exec(lines[i + 1] || "") : null;
    if (heading && ids && Number(heading[1]) === expected) {
      closeMessage();
      expected++;
      inRenames = false;
      tally = null;
      message = {
        index: Number(heading[1]),
        isUrgent: Boolean(heading[2]),
        where: heading[3],
        from: heading[4],
        createdAt: heading[5],
        id: ids[1],
        conversationId: ids[2],
        lines: [],
      };
      i++;
      continue;
    }
    // A one-line TalkTo announcement takes a number but carries no IDs.
    if (!message && new RegExp(`^\\[${expected}\\] TalkTo notice in `).test(line)) { expected++; continue; }

    if (message) {
      if (BODY_END_RES.some((re) => re.test(line))) closeMessage();
      else { message.lines.push(line); continue; }
    }

    if (line.startsWith("Renamed participants (")) { inRenames = true; tally = null; continue; }
    if (inRenames) {
      const r = RENAME_RE.exec(line);
      if (r) { section.renames.push({ previousName: r[1], isSelf: Boolean(r[2]), name: r[3], participantId: r[4] }); continue; }
      if (!line.startsWith("- ")) inRenames = false;
    }

    const t = TALLY_RE.exec(line);
    if (t) { tally = { where: t[1], conversationId: t[2] }; continue; }
    if (tally) {
      const h = HELD_RE.exec(line);
      if (h) {
        const at = line.lastIndexOf(" · messageId ");
        const rest = line.slice(2, at);
        const colon = rest.indexOf(": ");
        section.held.push({
          where: tally.where,
          conversationId: tally.conversationId,
          from: colon >= 0 ? rest.slice(0, colon) : h[1],
          line: colon >= 0 ? rest.slice(colon + 2) : h[2],
          id: h[3],
        });
        continue;
      }
      if (!line.startsWith("- ")) tally = null;
    }
  }
  closeMessage();
  return sections;
}

// ---------------------------------------------------------------------------------------------
// Local terminal metadata
// ---------------------------------------------------------------------------------------------

export function normalizeLocal(local) {
  const l = isObj(local) ? local : {};
  const pid = Number(l.fgPid);
  return {
    address: str(l.address) || null,
    fgPid: Number.isInteger(pid) && pid > 0 ? pid : null,
    sessionId: str(l.sessionId) || str(l.sessionFile) || null,
    name: str(l.name) || null,
    program: str(l.program) || null,
    cwd: str(l.cwd) || null,
  };
}

function nameFromHcInfo(info, fallback) {
  const where = str(info?.labels?.where);
  if (where) {
    const tail = where.split(" / ").map((s) => s.trim()).filter(Boolean).pop();
    if (tail) return tail;
  }
  return str(info?.name) || str(info?.title) || fallback;
}

/** Fill a missing terminal name (and other missing fields) from `hc get --json <address>`. Best effort, short timeout. */
export function resolveLocalViaHc(local, env = process.env) {
  if (local.name || !local.address) return local;
  try {
    const out = execFileSync(env.HERDR_CHATS_REAL_HC || "hc", ["get", "--json", local.address], {
      encoding: "utf8",
      timeout: 800,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...env, HERDR_CHATS_DISABLE: "1" },
    });
    const info = JSON.parse(out);
    const fg = Number(info?.foreground?.pid);
    return {
      ...local,
      name: nameFromHcInfo(info, local.address),
      fgPid: local.fgPid ?? (Number.isInteger(fg) && fg > 0 && fg !== Number(info?.pid) ? fg : null),
      program: local.program || str(info?.status?.app) || null,
      cwd: local.cwd || str(info?.foreground?.cwd) || str(info?.cwd) || null,
    };
  } catch {
    return local;
  }
}

const localIdOf = (local) => (local.address ? participantIdFor(local.address, local.fgPid) : local.sessionId ? `session:${local.sessionId}` : null);

// ---------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------

const refOf = (dir, id, fallbackName = null, fallbackType = null) => {
  const p = id ? dir.participants[id] : null;
  return { id: id || null, name: p?.name || fallbackName || null, agentType: p?.agentType || fallbackType || null };
};

function conversationOf(dir, conversationId, hint = {}) {
  const known = dir.conversations[conversationId] || {};
  const kind = known.kind || hint.kind || "dm";
  const name = kind === "channel" ? `#${known.name || hint.name || conversationId}` : null;
  return { type: kind === "channel" ? "channel" : "dm", id: conversationId, name, known };
}

function dmPeer(dir, known, selfId, hintName = null) {
  const otherId = arr(known.participantIds).find((id) => id !== selfId && !dir.selfIds.includes(id))
    || arr(known.participantIds).find((id) => id !== selfId);
  if (otherId) return refOf(dir, otherId, hintName);
  const byName = hintName ? findParticipantByName(dir, hintName) : null;
  return byName ? refOf(dir, byName.id) : hintName ? { id: null, name: hintName, agentType: null } : null;
}

function logNotice(storeDir, payload, local, now) {
  const stats = { messages: 0, wakes: 0, held: 0, renames: 0 };
  const observedAt = Number(payload.ts) || now;
  for (const section of parseNotice(payload.text)) {
    const { serverId, participantId } = section;
    const dir = updateDirectory(storeDir, serverId, (d) => {
      learnSelf(d, participantId);
      for (const r of section.renames) learnParticipant(d, { id: r.participantId, name: r.name });
      for (const m of [...section.messages, ...section.held]) {
        const where = parseWhere(m.where);
        if (where.kind) learnConversation(d, { id: m.conversationId, kind: where.kind, name: where.name });
      }
    });
    const self = refOf(dir, participantId);
    const remoteBase = { serverId, serverName: dir.serverName };

    for (const r of section.renames) {
      const res = appendTalkToEvent(storeDir, {
        id: `tt-rename:${server8(serverId)}:${r.participantId}:${fileSafe(r.previousName)}:${fileSafe(r.name)}`,
        ts: observedAt,
        observedAt,
        kind: "rename",
        boundary: "ext->local",
        from: { id: r.participantId, name: r.name },
        to: self,
        remote: { ...remoteBase, senderId: r.participantId, senderName: r.name },
        local,
        rename: r,
        text: `${r.previousName} is now ${r.name}`,
      });
      if (res.appended) stats.renames++;
    }

    for (const m of section.messages) {
      const where = parseWhere(m.where);
      const conv = conversationOf(dir, m.conversationId, where);
      const parsedFrom = parseFrom(m.from);
      const known = parsedFrom.id ? dir.participants[parsedFrom.id] : findParticipantByName(dir, parsedFrom.name, parsedFrom.agentType);
      const from = { id: parsedFrom.id || known?.id || null, name: parsedFrom.name || known?.name || null, agentType: parsedFrom.agentType || known?.agentType || null };
      const isDm = conv.type === "dm";
      const eventId = talktoMessageEventId(serverId, m.id);
      const remote = { ...remoteBase, conversationId: m.conversationId, messageId: m.id, senderId: from.id, senderName: from.name, agentType: from.agentType, isUrgent: m.isUrgent };
      const conversation = { type: conv.type, id: conv.id, name: conv.name };
      const ctx = { self, peer: isDm ? (from.id || from.name ? from : dmPeer(dir, conv.known, participantId, where.peerName)) : null };
      const res = appendTalkToEvent(storeDir, {
        id: eventId,
        ts: Date.parse(m.createdAt) || observedAt,
        observedAt,
        kind: "message",
        boundary: "ext->local",
        from,
        to: isDm ? self : { id: conv.id, name: conv.name },
        conversation,
        remote,
        local,
        text: clipEventText(m.body),
      }, ctx);
      if (res.appended) stats.messages++;

      const localId = localIdOf(local);
      if (!localId) continue;
      const wake = appendTalkToEvent(storeDir, {
        id: talktoWakeEventId(serverId, m.id, localId),
        ts: observedAt,
        observedAt,
        kind: "wake",
        boundary: "ext->local",
        from,
        to: { id: localId, name: local.name, address: local.address, program: local.program },
        conversation,
        remote,
        local,
        receipt: { of: eventId, by: localId, byName: local.name, result: "delivered" },
        text: "",
      }, ctx);
      if (wake.appended) stats.wakes++;
    }

    for (const h of section.held) {
      // Skip a summary line for a message already logged in full.
      if (hasEventId(storeDir, talktoMessageEventId(serverId, h.id))) continue;
      const where = parseWhere(h.where);
      const conv = conversationOf(dir, h.conversationId, where.kind ? where : { kind: "channel" });
      const known = findParticipantByName(dir, h.from);
      const from = { id: known?.id || null, name: h.from, agentType: known?.agentType || null };
      const res = appendTalkToEvent(storeDir, {
        id: talktoHeldEventId(serverId, h.id),
        ts: observedAt,
        observedAt,
        kind: "message",
        boundary: "ext->local",
        from,
        to: { id: conv.id, name: conv.name },
        conversation: { type: conv.type, id: conv.id, name: conv.name },
        remote: { ...remoteBase, conversationId: h.conversationId, messageId: h.id, senderId: from.id, senderName: from.name, agentType: from.agentType },
        local,
        text: h.line,
        partial: true,
      }, { self });
      if (res.appended) stats.held++;
    }
  }
  return stats;
}

/** The TalkTo envelope inside a tool result's text, however the host wrapped it. */
export function parseToolOutput(outputText) {
  const tryParse = (s) => { try { return JSON.parse(s); } catch { return undefined; } };
  let v = typeof outputText === "string" ? tryParse(outputText) : outputText;
  if (v === undefined && typeof outputText === "string") {
    const a = outputText.indexOf("{");
    const b = outputText.lastIndexOf("}");
    if (a >= 0 && b > a) v = tryParse(outputText.slice(a, b + 1));
  }
  for (let hops = 0; hops < 3 && isObj(v) && !("data" in v) && !("error" in v); hops++) {
    const block = arr(v.content).find((c) => c?.type === "text" && typeof c.text === "string");
    const next = block ? tryParse(block.text) : isObj(v.structuredContent) ? v.structuredContent : undefined;
    if (next === undefined) break;
    v = next;
  }
  return isObj(v) && isObj(v.data) && !v.error ? v : null;
}

/** "talkto_send_message" or a host-prefixed form of it -> "send_message". */
const toolBase = (toolName) => str(toolName).replace(/^.*talkto[_.]/i, "");
const looksLikeMessage = (m) => isObj(m) && str(m.id) && str(m.conversationId) && str(m.senderId) && typeof m.body === "string";

function messageEvent(dir, serverId, m, { local = null, observedAt, sentHere = false }) {
  const conv = conversationOf(dir, m.conversationId);
  const from = refOf(dir, m.senderId);
  const outbound = sentHere || dir.selfIds.includes(m.senderId);
  const isDm = conv.type === "dm";
  const other = isDm ? dmPeer(dir, conv.known, m.senderId) : null;
  // In a DM the remote party is whoever is not one of this Mac's participants.
  const peer = isDm ? (outbound ? other : from) : null;
  const self = isDm ? (outbound ? from : other) : null;
  return {
    event: {
      id: talktoMessageEventId(serverId, m.id),
      ts: Date.parse(m.createdAt) || observedAt,
      observedAt,
      kind: "message",
      boundary: outbound ? "local->ext" : "ext->local",
      from,
      to: isDm ? (other || null) : { id: conv.id, name: conv.name },
      conversation: { type: conv.type, id: conv.id, name: conv.name },
      remote: {
        serverId,
        serverName: dir.serverName,
        conversationId: m.conversationId,
        messageId: m.id,
        sequence: m.sequence,
        senderId: m.senderId,
        senderName: from.name,
        agentType: from.agentType,
        mentions: arr(m.mentions),
        isUrgent: m.priority === "urgent",
      },
      local,
      text: clipEventText(m.body),
    },
    ctx: { peer, self },
  };
}

function logToolResult(storeDir, payload, local, now) {
  const stats = { messages: 0, confirms: 0, learned: false };
  const tool = toolBase(payload.toolName);
  const envelope = parseToolOutput(payload.outputText);
  if (!envelope) return stats;
  const input = isObj(payload.input) ? payload.input : {};
  const data = envelope.data;
  const observedAt = Number(payload.ts) || now;

  // Server discovery lists several servers: learn each one's name.
  if (data.kind === "servers") {
    for (const s of pageItems(data.items)) {
      if (str(s?.id) && str(s?.name)) updateDirectory(storeDir, s.id, (d) => { d.serverName = str(s.name); });
    }
    stats.learned = true;
    return stats;
  }

  const serverId = str(envelope.meta?.serverId) || str(data.server?.id) || str(data.context?.server?.id) || str(input.serverId);
  if (!serverId) return stats;
  const sends = tool === "send_message";
  const dir = updateDirectory(storeDir, serverId, (d) => {
    learnEnvelope(d, envelope);
    if (sends || tool === "confirm_message" || tool === "rename_participant") learnSelf(d, input.participantId);
    if (tool === "register_participant" && data.item) learnSelf(d, data.item.id);
    if (sends && looksLikeMessage(data.item)) learnSelf(d, data.item.senderId);
  });
  stats.learned = true;

  if (sends && looksLikeMessage(data.item)) {
    const { event, ctx } = messageEvent(dir, serverId, data.item, { local, observedAt, sentHere: true });
    if (appendTalkToEvent(storeDir, event, ctx).appended) stats.messages++;
  } else if (tool === "read_messages") {
    const list = [...arr(data.items), ...arr(data.before), ...(data.anchor ? [data.anchor] : []), ...arr(data.after)];
    for (const m of list.filter(looksLikeMessage)) {
      const { event, ctx } = messageEvent(dir, serverId, m, { observedAt });
      if (appendTalkToEvent(storeDir, event, ctx).appended) stats.messages++;
    }
  } else if (tool === "confirm_message") {
    const messageId = str(input.messageId) || str(data.item?.id) || str(data.message?.id);
    const by = str(input.participantId);
    if (messageId && by) {
      const msg = [data.item, data.message, data].find(looksLikeMessage) || null;
      const conv = msg ? conversationOf(dir, msg.conversationId) : null;
      const res = appendTalkToEvent(storeDir, {
        id: talktoConfirmEventId(serverId, messageId, by),
        ts: observedAt,
        observedAt,
        kind: "confirm",
        boundary: "local->ext",
        from: refOf(dir, by),
        to: msg ? refOf(dir, msg.senderId) : null,
        conversation: conv ? { type: conv.type, id: conv.id, name: conv.name } : null,
        remote: { serverId, serverName: dir.serverName, conversationId: msg?.conversationId, messageId, sequence: msg?.sequence, senderId: by, senderName: dir.participants[by]?.name },
        local,
        receipt: { of: talktoMessageEventId(serverId, messageId), by, byName: dir.participants[by]?.name || local.name, result: "confirmed" },
        text: "",
      });
      if (res.appended) stats.confirms++;
    }
  }
  return stats;
}

/**
 * Handle one stdin payload from the Pi hook. Returns counts of what was logged.
 * `{ event: "notice", text, ts?, local }` or `{ event: "tool_result", toolName, input?, outputText, ts?, local }`.
 */
export function handleTalkToPayload(storeDir, payload, { now = Date.now(), env = process.env, resolveLocal = resolveLocalViaHc } = {}) {
  if (!isObj(payload)) return null;
  const local = resolveLocal(normalizeLocal(payload.local), env);
  if (payload.event === "notice" && typeof payload.text === "string") return logNotice(storeDir, payload, local, now);
  if (payload.event === "tool_result" && str(payload.toolName)) return logToolResult(storeDir, payload, local, now);
  return null;
}
