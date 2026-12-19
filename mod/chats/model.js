// Pure logic for Herdr Chats (no `herdr` or `gpui-kit` imports so check-chats.cjs runs it in Node).

export const JUMP_KEY = "chats.jump";
export const SEEN_KEY = "chats.seen";
export const DEFAULT_MSG_WINDOW = 80;
const PUT_MERGE_WINDOW_MS = 15_000;
const IMAGE_PATH_RE = /(?:^|[\s"'`<>()[\]{}|,;])((?:~\/|\/(?!\/))[^\s"'`<>()[\]{}|]+?\.(?:png|jpe?g|webp|gif|bmp|tiff))(?=$|[\s"'`<>()[\]{}|,:;!?]|\.(?=$|[\s"'`<>()[\]{}|,:;!?]))/gi;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SHELL_NAMES = new Set(["zsh", "bash", "sh", "fish", "nu", "pwsh", "dash", "ksh", "shell"]);

export function sanitizeId(id) {
  return String(id || "unknown").trim().replace(/[^a-zA-Z0-9.@_-]+/g, "_");
}

export function addressOfParticipant(id) {
  const s = String(id || "");
  const at = s.indexOf("@");
  return at >= 0 ? s.slice(0, at) : s;
}

export function pidOfParticipant(id) {
  const s = String(id || "");
  const at = s.indexOf("@");
  if (at < 0) return null;
  const n = Number(s.slice(at + 1));
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function pairIdFor(a, b) {
  const [x, y] = [String(a || "human"), String(b || "unknown")].sort((l, r) => l.localeCompare(r));
  return `${sanitizeId(x)}--${sanitizeId(y)}`;
}

export function normalizeProgram(raw) {
  if (!raw || typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes("claude")) return "claude";
  if (lower.includes("codex")) return "codex";
  if (lower.includes("antigravity") || lower === "agy") return "agy";
  if (lower.includes("cursor")) return "cursor";
  if (lower.includes("opencode")) return "opencode";
  if (lower === "pi") return "pi";
  if (lower === "human") return "human";
  if (SHELL_NAMES.has(lower)) return "shell";
  return lower;
}

export function extractInlineImages(text, homeDir = "") {
  if (!text || typeof text !== "string" || (!text.includes("/") && !text.includes("~"))) return [];
  const seen = new Set();
  const out = [];
  IMAGE_PATH_RE.lastIndex = 0;
  let m;
  while ((m = IMAGE_PATH_RE.exec(text)) !== null) {
    let raw = m[1];
    if (raw.startsWith("~/") && homeDir) raw = `${homeDir}${raw.slice(1)}`;
    if (seen.has(raw)) continue;
    seen.add(raw);
    const name = raw.split("/").pop() || raw;
    out.push({ path: raw, name, size: null, isImage: true, inline: true });
  }
  return out;
}

/** A TalkTo DM or channel projected into the index (no a/b pair). Absent `type` means a local 1:1 thread. */
export function isRemoteThread(thread) {
  return Boolean(thread && (thread.type === "dm" || thread.type === "channel"));
}

/** Remote thread IDs are `tt-<server8>-dm-<conversationId>` or `tt-<server8>-ch-<conversationId>`. */
export function isRemoteThreadId(id) {
  return /^tt-[A-Za-z0-9]+-(?:dm|ch)-./.test(String(id || ""));
}

export function parseIndex(raw) {
  const empty = { version: 1, updatedAt: 0, agents: {}, threads: {}, byAddress: new Map(), remoteThreads: [], channels: [], dms: [] };
  if (!raw || typeof raw !== "string") return empty;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return empty;
    const threads = parsed.threads && typeof parsed.threads === "object" ? parsed.threads : {};
    const byAddress = new Map();
    const addAddr = (addr, thread) => {
      if (!addr) return;
      let list = byAddress.get(addr);
      if (!list) { list = []; byAddress.set(addr, list); }
      list.push(thread);
    };
    const remoteThreads = [];
    for (const thread of Object.values(threads)) {
      if (!thread) continue;
      // Remote DMs and channels have no a/b pair: index them apart so 1:1 peer lookups never see them.
      if (isRemoteThread(thread)) { remoteThreads.push(thread); continue; }
      if (!thread.a || !thread.b) continue;
      const aAddr = thread.aAddress || addressOfParticipant(thread.a);
      const bAddr = thread.bAddress || addressOfParticipant(thread.b);
      addAddr(aAddr, thread);
      if (bAddr !== aAddr) addAddr(bAddr, thread);
    }
    remoteThreads.sort((x, y) => (Number(y.lastAt) || 0) - (Number(x.lastAt) || 0));
    return {
      version: 1,
      updatedAt: Number(parsed.updatedAt) || 0,
      agents: parsed.agents && typeof parsed.agents === "object" ? parsed.agents : {},
      threads,
      byAddress,
      remoteThreads,
      channels: remoteThreads.filter((t) => t.type === "channel"),
      dms: remoteThreads.filter((t) => t.type === "dm"),
    };
  } catch {
    return empty;
  }
}

export function isExternalBot(storedAgent) {
  const prog = normalizeProgram(storedAgent?.program);
  return Boolean(prog && (prog === "grokbot" || prog.startsWith("grokbot:")));
}

export function botIconFor(programKey, modDir = "mods/chats") {
  if (typeof programKey !== "string") return null;
  if (programKey.trim().toLowerCase() === "grokbot") return `${modDir}/icons/grokbot.png`;
  return null;
}

/**
 * Extract live foreground agent PID from `hc get --json` output:
 * - positive integer: agent running as a child of a shell (fg !== pid)
 * - null: direct-exec agent (fg === pid, e.g. `hc run ... pi`) or missing pid
 * - 0: terminal is a plain interactive shell (agent exited or never started)
 */
export function probePidFromHcInfo(info) {
  if (!info || typeof info !== "object") return null;
  const fg = Number(info.foreground?.pid);
  const rootPid = Number(info.pid);
  if (!Number.isInteger(fg) || fg <= 0) return null;
  if (fg !== rootPid) return fg;
  const fgProg = normalizeProgram(info.foreground?.name);
  if (fgProg === "shell") return 0;
  if (info.status?.app || info.labels?.["pi.session.file"]) return null;
  const rootBin = Array.isArray(info.argv) && info.argv[0] ? String(info.argv[0]).split("/").pop() : "";
  const prog = fgProg || normalizeProgram(rootBin);
  if (prog && prog !== "shell" && prog !== "human") return null;
  return 0;
}

/**
 * True only when a live terminal currently hosts the SAME agent instance that participated in a thread.
 * Prevents an exited shell or a newly launched agent in the same pane from inheriting prior chats.
 */
export function participantMatchesLive(participantId, storedAgent, live) {
  if (!live || live.isShell || !live.isAgent) return false;
  const storedPid = Number(storedAgent?.fgPid) || pidOfParticipant(participantId);
  const livePid = Number(live.fgPid) || null;
  if (storedPid && livePid && storedPid !== livePid) return false;

  const storedProg = normalizeProgram(storedAgent?.program);
  const liveProg = normalizeProgram(live.programKey);
  if (storedProg && liveProg && storedProg !== liveProg) return false;

  if (storedAgent?.sessionId && live.sessionId && storedAgent.sessionId !== live.sessionId) return false;

  const storedTurn = Number(storedAgent?.turn);
  const liveTurn = Number(live.turn);
  if (Number.isFinite(storedTurn) && storedTurn > 0 && Number.isFinite(liveTurn) && liveTurn < storedTurn) {
    return false;
  }
  return true;
}

/**
 * Parse a thread JSONL file and attach recent `put` events from the same sender
 * onto the immediately following `message` within 15 seconds.
 */
export function parseThread(raw, homeDir = "") {
  if (!raw || typeof raw !== "string") return [];
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === "object") entries.push(obj);
    } catch { /* skip malformed line */ }
  }

  const out = [];
  let pendingPuts = [];

  const flushPuts = () => {
    for (const p of pendingPuts) {
      out.push({
        ...p,
        text: p.text || (p.attachment?.name ? `Sent file ${p.attachment.name}` : "Sent file"),
        attachments: p.attachment ? [p.attachment] : [],
      });
    }
    pendingPuts = [];
  };

  for (const entry of entries) {
    if (entry.kind === "put" && entry.attachment) {
      pendingPuts.push(entry);
      continue;
    }
    const matching = [];
    const leftover = [];
    for (const p of pendingPuts) {
      if (p.from === entry.from && Math.abs((entry.ts || 0) - (p.ts || 0)) <= PUT_MERGE_WINDOW_MS) {
        matching.push(p.attachment);
      } else {
        leftover.push(p);
      }
    }
    pendingPuts = leftover;
    flushPuts();
    const explicit = [
      ...matching,
      ...(entry.attachment ? [entry.attachment] : []),
    ];
    const seenPaths = new Set(explicit.map((a) => a?.path).filter(Boolean));
    const inlineImgs = extractInlineImages(entry.text, homeDir).filter((a) => !seenPaths.has(a.path));
    out.push({
      ...entry,
      attachments: [...explicit, ...inlineImgs],
    });
  }
  flushPuts();
  return out;
}

export function windowMessages(messages, limit = DEFAULT_MSG_WINDOW) {
  if (!Array.isArray(messages) || messages.length <= limit || limit <= 0) {
    return { visible: messages || [], hiddenCount: 0 };
  }
  const hiddenCount = messages.length - limit;
  return { visible: messages.slice(hiddenCount), hiddenCount };
}

export function isHumanParticipant(id, addr = null) {
  const a = String(addr || addressOfParticipant(id)).trim().toLowerCase();
  return !a || a === "human";
}

/** One 1:1 thread seen from one side (`isA`): who the peer is, whether it is still live, and unread state. */
export function buildPeer(index, thread, isA, liveMap = new Map(), seenMap = {}) {
  const aAddr = thread.aAddress || addressOfParticipant(thread.a);
  const bAddr = thread.bAddress || addressOfParticipant(thread.b);
  const myId = isA ? thread.a : thread.b;
  const peerId = isA ? thread.b : thread.a;
  const peerAddr = isA ? bAddr : aAddr;
  const storedMe = index.agents?.[myId] || null;
  const livePeer = liveMap.get(peerAddr) || null;
  const storedPeer = index.agents?.[peerId] || null;
  const external = isExternalBot(storedPeer);
  const peerAlive = !external && Boolean(livePeer) && participantMatchesLive(peerId, storedPeer, livePeer);
  const status = external ? "external" : peerAlive ? (livePeer.status || "idle") : "exited";
  const name = peerAlive
    ? (livePeer.title || livePeer.name || storedPeer?.name || peerAddr)
    : (storedPeer?.name || peerAddr);
  const program = peerAlive
    ? (livePeer.programKey || storedPeer?.program || null)
    : (storedPeer?.program || null);
  const seenAt = Number(seenMap?.[thread.id]) || 0;
  const unread = Boolean(thread.lastAt && (thread.lastFrom === peerId || addressOfParticipant(thread.lastFrom) === peerAddr) && thread.lastAt > seenAt);
  return {
    threadId: thread.id,
    myId,
    myStoredName: storedMe?.name || null,
    myStoredProgram: storedMe?.program || null,
    peerId,
    peerAddress: peerAddr,
    peerName: name,
    peerProgram: program,
    peerProgramObj: peerAlive ? (livePeer?.program || null) : null,
    status,
    external,
    exited: status === "exited",
    count: Number(thread.count) || 0,
    lastAt: Number(thread.lastAt) || 0,
    lastFrom: thread.lastFrom || null,
    lastPreview: thread.lastPreview || "",
    unread,
  };
}

export function peersForAgent(index, address, liveMap = new Map(), seenMap = {}) {
  if (!index || !address || isHumanParticipant(address)) return [];
  const liveMe = liveMap.get(address) || null;
  // If this tab is currently a plain shell (agent exited), it has no active chats.
  if (liveMe && (liveMe.isShell || !liveMe.isAgent)) return [];

  const list = index.byAddress instanceof Map
    ? (index.byAddress.get(address) || [])
    : Object.values(index.threads || {}).filter((t) => {
        if (!t || isRemoteThread(t) || !t.a || !t.b) return false;
        const aAddr = t.aAddress || addressOfParticipant(t.a);
        const bAddr = t.bAddress || addressOfParticipant(t.b);
        return aAddr === address || bAddr === address;
      });

  const peers = [];
  for (const thread of list) {
    if (isRemoteThread(thread)) continue;
    const aAddr = thread.aAddress || addressOfParticipant(thread.a);
    const bAddr = thread.bAddress || addressOfParticipant(thread.b);
    // Agent-to-agent comms only: skip direct human threads.
    if (isHumanParticipant(thread.a, aAddr) || isHumanParticipant(thread.b, bAddr)) continue;
    const isA = aAddr === address;
    const myId = isA ? thread.a : thread.b;
    const storedMe = index.agents?.[myId] || null;
    if (liveMe && !participantMatchesLive(myId, storedMe, liveMe)) continue;
    peers.push(buildPeer(index, thread, isA, liveMap, seenMap));
  }
  peers.sort((a, b) => (b.lastAt - a.lastAt) || (a.peerName < b.peerName ? -1 : a.peerName > b.peerName ? 1 : 0));
  return peers;
}

export function chatSummaryForAgent(index, address, seenMap = {}, liveMe = null) {
  if (!index || !address || isHumanParticipant(address)) return { peers: 0, unread: 0, latestThreadId: null };
  if (liveMe && (liveMe.isShell || !liveMe.isAgent)) return { peers: 0, unread: 0, latestThreadId: null };

  const list = index.byAddress instanceof Map
    ? (index.byAddress.get(address) || [])
    : Object.values(index.threads || {}).filter((t) => {
        if (!t || isRemoteThread(t) || !t.a || !t.b) return false;
        const aAddr = t.aAddress || addressOfParticipant(t.a);
        const bAddr = t.bAddress || addressOfParticipant(t.b);
        return aAddr === address || bAddr === address;
      });

  let peers = 0;
  let unread = 0;
  let latestThreadId = null;
  let latestAt = -1;

  for (const thread of list) {
    if (isRemoteThread(thread)) continue;
    const aAddr = thread.aAddress || addressOfParticipant(thread.a);
    const bAddr = thread.bAddress || addressOfParticipant(thread.b);
    if (isHumanParticipant(thread.a, aAddr) || isHumanParticipant(thread.b, bAddr)) continue;
    const isA = aAddr === address;
    const myId = isA ? thread.a : thread.b;
    const peerId = isA ? thread.b : thread.a;
    const peerAddr = isA ? bAddr : aAddr;
    if (liveMe && !participantMatchesLive(myId, index.agents?.[myId], liveMe)) continue;

    peers++;
    const seenAt = Number(seenMap?.[thread.id]) || 0;
    if (thread.lastAt && (thread.lastFrom === peerId || addressOfParticipant(thread.lastFrom) === peerAddr) && thread.lastAt > seenAt) unread++;
    if ((thread.lastAt || 0) > latestAt) {
      latestAt = thread.lastAt || 0;
      latestThreadId = thread.id;
    }
  }
  return { peers, unread, latestThreadId };
}

export function parseChatLink(link) {
  if (!link) return null;
  if (link.kind === "url" && typeof link.url === "string") {
    const m = /^herdr-chat:\/\/([^/?#]+)(?:\/([^/?#]+))?/.exec(link.url);
    if (m) {
      const a = decodeURIComponent(m[1]);
      const b = m[2] ? decodeURIComponent(m[2]) : null;
      return b
        ? { threadId: pairIdFor(a, b), from: a, to: b }
        : { threadId: a, from: null, to: null };
    }
  }
  if (link.kind === "file" && typeof link.path === "string") {
    const m = /\/herdr-chats\/threads\/([^/]+)\.jsonl$/.exec(link.path);
    if (m) return { threadId: m[1], from: null, to: null };
  }
  return null;
}

export function formatClock(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  const h = d.getHours();
  const m = d.getMinutes();
  return `${h < 10 ? "0" : ""}${h}:${m < 10 ? "0" : ""}${m}`;
}

export function dayBounds(now = Date.now()) {
  const d = new Date(now);
  const todayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const yestStart = todayStart - 86_400_000;
  return { todayStart, yestStart, tomorrowStart: todayStart + 86_400_000 };
}

export function formatDayFast(ts, bounds) {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  if (ts >= bounds.todayStart && ts < bounds.tomorrowStart) return "Today";
  if (ts >= bounds.yestStart && ts < bounds.todayStart) return "Yesterday";
  const d = new Date(ts);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

export function formatDay(ts, now = Date.now()) {
  return formatDayFast(ts, dayBounds(now));
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function harnessGlyph(programKey) {
  const k = String(programKey || "").toLowerCase();
  if (k === "grokbot") return { text: "G", tone: "ansi6" };
  if (k.startsWith("grokbot:")) {
    const parts = k.slice("grokbot:".length).split(/[^a-z0-9]+/).filter(Boolean);
    const letters = parts.length >= 2
      ? (parts[0][0] + parts[1][0]).toUpperCase()
      : (parts[0]?.slice(0, 2) || "G").toUpperCase();
    return { text: letters, tone: "ansi6" };
  }
  if (k.includes("pi")) return { text: "π", tone: "ansi5" };
  if (k.includes("claude")) return { text: "C", tone: "blocked" };
  if (k.includes("codex")) return { text: "X", tone: "ansi2" };
  if (k.includes("agy") || k.includes("antigravity") || k.includes("gemini")) return { text: "A", tone: "accent" };
  if (k.includes("cursor")) return { text: "Cu", tone: "ansi6" };
  if (k.includes("opencode")) return { text: "O", tone: "muted" };
  if (k === "human") return { text: "I", tone: "ansi2" };
  return { text: "T", tone: "muted" };
}

/** True when a key event carries ⌃, ⌥ or ⌘: a chord for the keymap, not one of Chats' bare-letter actions. Shift is allowed. */
export function chordHeld(modifiers) {
  return Boolean(modifiers && (modifiers.control || modifiers.alt || modifiers.platform));
}

// ---------------------------------------------------------------------------------------------
// Unified view: scope, filters, remote threads, receipts and provenance
// ---------------------------------------------------------------------------------------------

export const SCOPE_TERMINAL = "terminal";
export const SCOPE_COMPUTER = "computer";
export const SCOPES = [
  { id: SCOPE_TERMINAL, label: "This terminal" },
  { id: SCOPE_COMPUTER, label: "My Computer" },
];
export const FILTERS = [
  { id: "all", label: "All" },
  { id: "external", label: "External" },
  { id: "local", label: "Local" },
  { id: "woke", label: "Woke me" },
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

export function nextFilter(filter, delta = 1) {
  const at = Math.max(0, FILTERS.findIndex((f) => f.id === filter));
  return FILTERS[(at + delta + FILTERS.length) % FILTERS.length].id;
}

/** "ext->local" -> "ext→local", "local<->local" -> "local↔local". */
export function boundaryLabel(boundary) {
  return String(boundary || "").replace("<->", "↔").replace("->", "→");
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
      name: liveMe?.title || liveMe?.name || peer.myStoredName || myAddr,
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

const FILTER_TESTS = {
  all: () => true,
  external: (r) => r.external,
  local: (r) => !r.external,
  woke: (r) => Boolean(r.wake),
};

export function rowMatchesFilter(row, filter) {
  return (FILTER_TESTS[filter] || FILTER_TESTS.all)(row);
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
 * The "My Computer" list: CHANNELS, REMOTE (DMs and bot threads grouped by actor) and LOCAL,
 * after the filter. `counts` are per filter, before filtering, for the filter bar.
 */
export function computerSections(index, liveMap = new Map(), seenMap = {}, { filter = "all", focusAddress = null, now = Date.now() } = {}) {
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
  const all = [...remote, ...local];
  const counts = {};
  for (const f of FILTERS) counts[f.id] = all.filter((r) => rowMatchesFilter(r, f.id)).length;
  const keep = (r) => rowMatchesFilter(r, filter);
  return {
    filter,
    counts,
    channels: remote.filter((r) => r.kind === "channel" && keep(r)),
    remote: groupByActor([...remote.filter((r) => r.kind === "dm"), ...local.filter((r) => r.external)].filter(keep)),
    local: local.filter((r) => !r.external && keep(r)),
  };
}

/** The rows a cursor can land on, in the order they are drawn. LOCAL contributes only while open. */
export function flattenSections(sections, localOpen = false) {
  if (!sections) return [];
  return [
    ...sections.channels,
    ...sections.remote.flatMap((g) => g.rows),
    ...(localOpen || sections.filter === "local" ? sections.local : []),
  ];
}

export function wakeLabel(wake) {
  const where = wake?.address || addressOfParticipant(wake?.by) || "a terminal";
  const name = wake?.name && wake.name !== where ? ` · ${wake.name}` : "";
  return `woke ${where}${name}`;
}

/**
 * Parse a remote thread file: messages oldest first, each with the wake and confirm receipts that
 * name it. A message first logged as a one-line summary is replaced by its full text when that arrives.
 */
export function parseRemoteThread(raw) {
  if (!raw || typeof raw !== "string") return [];
  const byKey = new Map();
  const receipts = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (!obj || typeof obj !== "object") continue;
    if (obj.kind === "wake" || obj.kind === "confirm") { receipts.push(obj); continue; }
    if (obj.kind !== "message") continue;
    const key = obj.messageId || obj.id;
    const prev = byKey.get(key);
    if (prev && !prev.partial && obj.partial) continue;
    byKey.set(key, obj);
  }
  const messages = [...byKey.values()].map((m) => {
    const outbound = m.boundary === "local->ext";
    return {
      ...m,
      remote: true,
      outbound,
      via: outbound && m.local?.address ? { address: m.local.address, name: m.local.name || null } : null,
      wakes: [],
      confirms: [],
      attachments: [],
    };
  });
  const byId = new Map(messages.map((m) => [m.id, m]));
  for (const r of receipts) {
    const target = byId.get(r.receipt?.of);
    if (!target) continue;
    if (r.kind === "wake") {
      const base = {
        id: r.id,
        at: Number(r.observedAt) || Number(r.ts) || 0,
        by: r.receipt?.by || null,
        address: r.local?.address || addressOfParticipant(r.receipt?.by) || null,
        name: r.receipt?.byName || r.local?.name || null,
        result: r.receipt?.result || null,
      };
      const wake = { ...base, label: wakeLabel(base) };
      if (!target.wakes.some((w) => w.id === wake.id)) target.wakes.push(wake);
    } else {
      target.confirms.push({ id: r.id, at: Number(r.ts) || 0, by: r.receipt?.by || null, name: r.receipt?.byName || r.fromName || null });
    }
  }
  messages.sort((x, y) => ((x.ts || 0) - (y.ts || 0)) || ((x.sequence || 0) - (y.sequence || 0)));
  return messages;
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
      { label: "boundary", value: boundaryLabel(message.boundary) },
      { label: "server", value: joinDot(thread?.serverName, message.serverId || thread?.serverId) },
      { label: "conversation", value: joinDot(channel ? "channel" : "dm", thread?.conversationName, message.conversationId || thread?.conversationId) },
      { label: "sequence", value: message.sequence === null || message.sequence === undefined ? "—" : String(message.sequence) },
      { label: "messageId", value: message.messageId || "—" },
      { label: "from", value: joinDot(message.fromName, message.fromAgentType, message.from) || "—" },
      { label: "to", value: to || "—" },
      ...(message.via ? [{ label: "via terminal", value: joinDot(message.via.address, message.via.name), terminal: message.via.address }] : []),
      ...(message.wakes?.length
        ? message.wakes.map((w) => ({ label: "woke terminal", value: joinDot(w.address, w.name, w.by, formatClock(w.at)), terminal: w.address }))
        : [{ label: "woke terminal", value: message.outbound ? "—" : (message.partial ? "none (held summary)" : "none recorded") }]),
      ...(message.confirms?.length ? [{ label: "confirmed by", value: message.confirms.map((c) => c.name || c.by).join(", ") }] : []),
      ...(message.isUrgent ? [{ label: "priority", value: "urgent" }] : []),
      ...(message.partial ? [{ label: "body", value: "first line only (held channel summary)" }] : []),
      { label: "event", value: message.id || "—" },
    ];
  }
  const fromBot = isExternalBot(index?.agents?.[message.from]) || isExternalBot({ program: message.fromProgram });
  const toBot = isExternalBot(index?.agents?.[message.to]) || isExternalBot({ program: message.toProgram });
  const transport = toBot ? "grokbot-webhook" : "hc";
  return [
    { label: "transport", value: transport },
    { label: "boundary", value: boundaryLabel(fromBot ? "ext->local" : toBot ? "local->ext" : "local<->local") },
    { label: "conversation", value: joinDot("local", thread?.id) },
    { label: "kind", value: message.kind || "message" },
    { label: "from", value: joinDot(message.fromName, message.fromProgram, message.from) || "—", terminal: fromBot ? null : (message.fromAddress || null) },
    { label: "to", value: joinDot(message.toName, message.toProgram, message.to) || "—", terminal: toBot ? null : (message.toAddress || null) },
    { label: "event", value: message.id ? `${transport === "hc" ? "hc" : "gb"}:${message.id}` : "—" },
  ];
}
