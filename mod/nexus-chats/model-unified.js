// Unified view logic: scopes, computer sections, mentions, and message provenance.

import {
  addressOfParticipant,
  formatClock,
  isExternalBot,
  isHumanParticipant,
  isRemoteThread,
  participantMatchesLive,
} from "./model-core.js";
import { buildPeer, liveTerminalDisplayName } from "./model-peers.js";

export const SCOPE_TERMINAL = "terminal";
export const SCOPE_COMPUTER = "computer";

export const SCOPES = [
  { id: SCOPE_TERMINAL, label: "This agent" },
  { id: SCOPE_COMPUTER, label: "My Computer" },
];

/** Bot threads whose bridge terminal is gone stay listed this long, and at most this many per bot. */
const BOT_RECENT_MS = 14 * 86_400_000;
const BOT_STALE_KEEP = 3;

/** The scope shown until the person picks one: the focused agent's peers when it has any, else the whole Mac. */
export function defaultScope(hasFocusedAgent, peerCount) {
  return hasFocusedAgent && peerCount > 0 ? SCOPE_TERMINAL : SCOPE_COMPUTER;
}

export function otherScope(scope) {
  return scope === SCOPE_COMPUTER ? SCOPE_TERMINAL : SCOPE_COMPUTER;
}

const shortId = (id) => {
  const s = String(id || "");

  return s.length > 10 ? `${s.slice(0, 8)}…` : s;
};

/** One remote thread as a list row. */
export function remoteRow(thread, seenMap = {}) {
  const channel = thread.type === "channel";

  const title = channel
    ? (thread.conversationName || `#${shortId(thread.conversationId)}`)
    : (thread.peerName || thread.members?.find((m) => m?.name)?.name || "Direct chat");

  const outbound = thread.boundary === "local->ext";
  const lastAt = Number(thread.lastAt) || 0;

  const wake = thread.lastWake && (thread.lastWake.address || thread.lastWake.by)
    ? {
        address: thread.lastWake.address || addressOfParticipant(thread.lastWake.by),
        name: thread.lastWake.byName || null,
        at: Number(thread.lastWake.at) || 0,
      }
    : null;

  const preview = thread.lastPreview || "";

  return {
    threadId: thread.id,
    kind: channel ? "channel" : "dm",
    title,
    actorName: channel ? null : title,
    agentType: channel ? null : (thread.peerAgentType || thread.members?.find((m) => m?.agentType)?.agentType || null),
    serverName: thread.serverName || null,
    memberCount: Array.isArray(thread.members) ? thread.members.length : 0,
    preview: channel && thread.lastFromName && preview ? `${thread.lastFromName}: ${preview}` : preview,
    count: Number(thread.count) || 0,
    lastAt,
    boundary: thread.boundary || "ext->local",
    transport: "talkto",
    external: true,
    wake,
    via: thread.lastVia?.address || null,
    unread: Boolean(lastAt && !outbound && lastAt > (Number(seenMap?.[thread.id]) || 0)),
  };
}

/**
 * Local 1:1 threads worth listing machine-wide. Agent-to-agent threads need a live participant;
 * threads with an external bot count as remote and also stay while recent.
 */
export function localRows(index, liveMap = new Map(), seenMap = {}, { focusAddress = null, now = Date.now() } = {}) {
  const rows = [];

  for (const thread of Object.values(index?.threads || {})) {
    if (!thread || isRemoteThread(thread) || !thread.a || !thread.b) continue;
    const aAddr = thread.aAddress || addressOfParticipant(thread.a);
    const bAddr = thread.bAddress || addressOfParticipant(thread.b);

    if (isHumanParticipant(thread.a, aAddr) || isHumanParticipant(thread.b, bAddr)) continue;
    const storedA = index.agents?.[thread.a] || null;
    const storedB = index.agents?.[thread.b] || null;
    const aBot = isExternalBot(storedA);
    const bBot = isExternalBot(storedB);
    const aLive = !aBot && participantMatchesLive(thread.a, storedA, liveMap.get(aAddr) || null);
    const bLive = !bBot && participantMatchesLive(thread.b, storedB, liveMap.get(bAddr) || null);
    const external = aBot || bBot;
    const lastAt = Number(thread.lastAt) || 0;

    if (!aLive && !bLive && !(external && now - lastAt < BOT_RECENT_MS)) continue;

    // Viewpoint: the local side of a bot thread, else the focused terminal, else whichever side is live.
    const meIsA = external ? !aBot : focusAddress === bAddr ? false : focusAddress === aAddr ? true : aLive || !bLive;
    const peer = buildPeer(index, thread, meIsA, liveMap, {});
    const myAddr = meIsA ? aAddr : bAddr;
    const liveMe = (meIsA ? aLive : bLive) ? liveMap.get(myAddr) : null;

    const me = {
      address: myAddr,
      name: liveTerminalDisplayName(liveMe) || peer.myStoredName || myAddr,
      programKey: liveMe?.programKey || peer.myStoredProgram || null,
      program: liveMe?.program || null,
      live: Boolean(liveMe),
    };

    const fromBot = external && (thread.lastFrom === peer.peerId);
    rows.push({
      threadId: thread.id,
      kind: "local",
      title: external ? peer.peerName : `${me.name} ↔ ${peer.peerName}`,
      actorName: external ? peer.peerName : null,
      agentType: null,
      serverName: null,
      preview: thread.lastPreview || "",
      count: Number(thread.count) || 0,
      lastAt,
      boundary: external ? (fromBot ? "ext->local" : "local->ext") : "local<->local",
      transport: external ? "grokbot-webhook" : "hc",
      external,
      wake: null,
      via: external ? myAddr : null,
      // A bot thread whose bridge terminal has exited: history only.
      stale: external && !me.live,
      unread: Boolean(lastAt && lastAt > (Number(seenMap?.[thread.id]) || 0) && (!external || fromBot)),
      me,
      peer,
    });
  }

  rows.sort((x, y) => y.lastAt - x.lastAt);

  return rows;
}

/** Remote DMs and bot threads grouped by the remote actor, discovered by name, newest first. */
export function groupByActor(rows) {
  const groups = new Map();

  for (const row of rows) {
    const key = String(row.actorName || row.title || row.threadId).trim().toLowerCase();
    let g = groups.get(key);

    if (!g) {
      g = { key, name: row.actorName || row.title, agentType: null, rows: [], lastAt: 0, unread: false };
      groups.set(key, g);
    }

    g.rows.push(row);
    g.agentType = g.agentType || row.agentType || null;
    g.lastAt = Math.max(g.lastAt, row.lastAt);
    g.unread = g.unread || row.unread;
  }

  const out = [...groups.values()];

  for (const g of out) g.rows.sort((x, y) => y.lastAt - x.lastAt);
  out.sort((x, y) => y.lastAt - x.lastAt);

  return out;
}

/**
 * The "My Computer" list: channels, remote (DMs and bot threads grouped by actor) and local pairs.
 */
export function computerSections(index, liveMap = new Map(), seenMap = {}, { focusAddress = null, now = Date.now() } = {}) {
  const remote = (index?.remoteThreads || []).map((t) => remoteRow(t, seenMap));
  // A bot gets a new thread for every bridge session: keep the live ones and only the newest few dead ones.
  const staleSeen = new Map();

  const local = localRows(index, liveMap, seenMap, { focusAddress, now }).filter((r) => {
    if (!r.stale) return true;
    const key = String(r.actorName || r.title).toLowerCase();
    const n = (staleSeen.get(key) || 0) + 1;
    staleSeen.set(key, n);

    return n <= BOT_STALE_KEEP;
  });

  const localPairs = local.filter((r) => !r.external);
  // Always sort newest-first by lastAt so recent chats never sink below older live pairs.
  localPairs.sort((x, y) => y.lastAt - x.lastAt);

  return {
    channels: remote.filter((r) => r.kind === "channel"),
    remote: groupByActor([...remote.filter((r) => r.kind === "dm"), ...local.filter((r) => r.external)]),
    local: localPairs,
  };
}

/** The rows a cursor can land on, in the order they are drawn. LOCAL contributes only while open. */
export function flattenSections(sections, localOpen = false) {
  if (!sections) return [];

  return [
    ...sections.channels,
    ...sections.remote.flatMap((g) => g.rows),
    ...(localOpen ? sections.local : []),
  ];
}

/**
 * The threads drawn, plus the one open, as herdr-ctl may see them: only those with a side among `here`, the agents of the space
 * shown. Ids and addresses only: a display name can come from a message (resolvePeerDisplayName), so none is given.
 */
export function threadElements({ threads = {}, ids = [], openId = null, here = [], live = new Map() }) {
  const mine = new Set(here), elements = [];
  let outside = 0, openOutside = false;

  for (const id of new Set([...(openId ? [openId] : []), ...ids])) {
    const t = threads[id];
    const sides = t && !isRemoteThread(t) ? [t.aAddress || addressOfParticipant(t.a), t.bAddress || addressOfParticipant(t.b)] : [];

    if (!sides.some((a) => mine.has(a))) { outside++; openOutside ||= id === openId; continue; }

    elements.push({ key: `thread:${id}`, role: "thread", label: id, value: id === openId, detail: sides.map((a) => (live.has(a) ? a : `${a} (gone)`)).join(" ↔ ") });
  }

  return { elements, outside, openOutside };
}

/** The terminal ⌘↵ jumps to for a remote thread: the last one woken by it, or the last one that spoke in it. */
export function threadJumpAddress(thread, messages = []) {
  let best = null;

  for (const m of messages) {
    for (const w of m.wakes || []) if (w.address && (!best || w.at >= best.at)) best = { address: w.address, at: w.at };

    if (m.via?.address && (!best || (m.ts || 0) >= best.at)) best = { address: m.via.address, at: m.ts || 0 };
  }

  return best?.address || thread?.lastWake?.address || thread?.lastVia?.address || null;
}

const MENTION_RE = /@[A-Za-z0-9][A-Za-z0-9_.-]*/g;

/**
 * Split a message body for drawing: plain runs of lines stay one block, and a line holding an
 * @mention becomes words so the mention can be tinted. `self` marks a mention of one of `selfNames`.
 */
export function mentionBlocks(text, selfNames = []) {
  const body = typeof text === "string" ? text : "";

  if (!body.includes("@")) return [{ text: body, parts: null }];
  const mine = new Set(selfNames.filter(Boolean).map((n) => String(n).toLowerCase()));
  const blocks = [];
  let plain = [];
  const flush = () => { if (plain.length) { blocks.push({ text: plain.join("\n"), parts: null }); plain = []; } };

  for (const line of body.split("\n")) {
    MENTION_RE.lastIndex = 0;

    if (!MENTION_RE.test(line)) { plain.push(line); continue; }

    flush();
    const parts = [];

    for (const word of line.split(/\s+/).filter(Boolean)) {
      MENTION_RE.lastIndex = 0;
      const m = MENTION_RE.exec(word);

      if (!m || m.index !== 0) { parts.push({ text: word, mention: false, self: false }); continue; }

      const name = m[0].replace(/[.]+$/, "");
      parts.push({ text: name, mention: true, self: mine.has(name.slice(1).toLowerCase()) });
      const rest = word.slice(name.length);

      if (rest) parts.push({ text: rest, mention: false, self: false, glue: true });
    }

    blocks.push({ text: line, parts });
  }

  flush();

  return blocks;
}

/** UTC day file an event was appended to: `events/YYYY-MM-DD.jsonl` under the store. */
export function rawEventFile(storeDir, message) {
  const at = Number(message?.observedAt) || Number(message?.ts) || 0;

  if (!at) return null;

  return `${storeDir}/events/${new Date(at).toISOString().slice(0, 10)}.jsonl`;
}

const joinDot = (...parts) => parts.filter((p) => p !== null && p !== undefined && String(p) !== "").join(" · ");

/** Canonical event ID of a local message (same rule as `localEventId` in lib/store.mjs). */
function localEventId(transport, id) {
  if (/^[a-z][a-z0-9-]*:/i.test(id)) return id;
  const prefix = transport === "grokbot-webhook" ? "gb" : transport.startsWith("proj-") ? "proj" : "hc";

  return `${prefix}:${id}`;
}

/** Key-value provenance of one message, remote or local, for the inspector. */
export function provenanceRows(message, thread, index = null) {
  if (!message) return [];

  if (message.remote === true || isRemoteThread(thread)) {
    const channel = thread?.type === "channel";

    const to = channel
      ? (thread?.conversationName || message.toName || message.to)
      : message.outbound
        ? joinDot(thread?.peerName || message.toName, message.to || thread?.peerId)
        : joinDot(thread?.selfName || message.toName, message.to || thread?.selfId);

    return [
      { label: "transport", value: message.transport || "talkto" },
      { label: "server", value: joinDot(thread?.serverName, message.serverId || thread?.serverId) },
      { label: "conversation", value: joinDot(channel ? "channel" : "dm", thread?.conversationName, message.conversationId || thread?.conversationId) },
      ...(message.sequence === null || message.sequence === undefined ? [] : [{ label: "sequence", value: String(message.sequence) }]),
      ...(message.messageId ? [{ label: "message", value: message.messageId }] : []),
      { label: "from", value: joinDot(message.fromName, message.fromAgentType, message.from) || "—" },
      { label: "to", value: to || "—" },
      ...(message.via ? [{ label: "via terminal", value: joinDot(message.via.address, message.via.name), terminal: message.via.address }] : []),
      ...(message.wakes?.length
        ? message.wakes.map((w) => ({ label: "woke terminal", value: joinDot(w.address, w.name, w.by, formatClock(w.at)), terminal: w.address }))
        : []),
      ...(message.confirms?.length ? [{ label: "confirmed by", value: message.confirms.map((c) => c.name || c.by).join(", ") }] : []),
      ...(message.isUrgent ? [{ label: "priority", value: "urgent" }] : []),
      ...(message.partial ? [{ label: "body", value: "first line only (held channel summary)" }] : []),
      { label: "event", value: message.id || "—" },
    ];
  }

  const fromBot = isExternalBot(index?.agents?.[message.from]) || isExternalBot({ program: message.fromProgram });
  const toBot = isExternalBot(index?.agents?.[message.to]) || isExternalBot({ program: message.toProgram });
  const transport = message.transport || (toBot ? "grokbot-webhook" : "hc");
  const meta = message.meta && typeof message.meta === "object" ? message.meta : {};

  return [
    { label: "transport", value: transport },
    { label: "conversation", value: joinDot("local", thread?.id) },
    { label: "from", value: joinDot(message.fromName, message.fromProgram, message.from) || "—", terminal: fromBot ? null : (message.fromAddress || null) },
    { label: "to", value: joinDot(message.toName, message.toProgram, message.to) || "—", terminal: toBot ? null : (message.toAddress || null) },
    ...(index?.agents?.[message.from]?.sessionId ? [{ label: "session", value: index.agents[message.from].sessionId }] : []),
    ...[["project", meta.project], ["task", meta.taskId], ["card", meta.cardId], ["channel", meta.channel]]
      .flatMap(([label, value]) => (value ? [{ label, value: String(value) }] : [])),
    { label: "event", value: message.id ? localEventId(transport, String(message.id)) : "—" },
  ];
}
