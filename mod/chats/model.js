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

export function parseIndex(raw) {
  const empty = { version: 1, updatedAt: 0, agents: {}, threads: {}, byAddress: new Map() };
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
    for (const thread of Object.values(threads)) {
      if (!thread || !thread.a || !thread.b) continue;
      const aAddr = thread.aAddress || addressOfParticipant(thread.a);
      const bAddr = thread.bAddress || addressOfParticipant(thread.b);
      addAddr(aAddr, thread);
      if (bAddr !== aAddr) addAddr(bAddr, thread);
    }
    return {
      version: 1,
      updatedAt: Number(parsed.updatedAt) || 0,
      agents: parsed.agents && typeof parsed.agents === "object" ? parsed.agents : {},
      threads,
      byAddress,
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

export function peersForAgent(index, address, liveMap = new Map(), seenMap = {}) {
  if (!index || !address || isHumanParticipant(address)) return [];
  const liveMe = liveMap.get(address) || null;
  // If this tab is currently a plain shell (agent exited), it has no active chats.
  if (liveMe && (liveMe.isShell || !liveMe.isAgent)) return [];

  const list = index.byAddress instanceof Map
    ? (index.byAddress.get(address) || [])
    : Object.values(index.threads || {}).filter((t) => {
        if (!t) return false;
        const aAddr = t.aAddress || addressOfParticipant(t.a);
        const bAddr = t.bAddress || addressOfParticipant(t.b);
        return aAddr === address || bAddr === address;
      });

  const peers = [];
  for (const thread of list) {
    const aAddr = thread.aAddress || addressOfParticipant(thread.a);
    const bAddr = thread.bAddress || addressOfParticipant(thread.b);
    // Agent-to-agent comms only: skip direct human threads.
    if (isHumanParticipant(thread.a, aAddr) || isHumanParticipant(thread.b, bAddr)) continue;
    const isA = aAddr === address;
    const myId = isA ? thread.a : thread.b;
    const peerId = isA ? thread.b : thread.a;
    const peerAddr = isA ? bAddr : aAddr;

    const storedMe = index.agents?.[myId] || null;
    if (liveMe && !participantMatchesLive(myId, storedMe, liveMe)) continue;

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

    peers.push({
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
    });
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
        if (!t) return false;
        const aAddr = t.aAddress || addressOfParticipant(t.a);
        const bAddr = t.bAddress || addressOfParticipant(t.b);
        return aAddr === address || bAddr === address;
      });

  let peers = 0;
  let unread = 0;
  let latestThreadId = null;
  let latestAt = -1;

  for (const thread of list) {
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
