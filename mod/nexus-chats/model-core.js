// Core pure logic for Herdr Chats: index parsing, incremental JSONL thread parsing,
// participant/program matching, links, time formatting, glyphs, and chords.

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
  const empty = { version: 1, updatedAt: 0, agents: {}, threads: {}, byAddress: new Map(), remoteThreads: [] };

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
    };
  } catch {
    return empty;
  }
}

export function isExternalBot(storedAgent) {
  const prog = normalizeProgram(storedAgent?.program);

  return Boolean(prog && (prog === "grokbot" || prog.startsWith("grokbot:")));
}

export function botIconFor(programKey, modDir = "mods/nexus-chats") {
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
  const state = createThreadState(homeDir);
  feedThread(state, parseJsonLines(raw));

  return threadMessages(state);
}

/** JSONL text -> parsed objects, skipping blank and malformed lines. */
export function parseJsonLines(raw) {
  const entries = [];

  if (!raw || typeof raw !== "string") return entries;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed) continue;

    try {
      const obj = JSON.parse(trimmed);

      if (obj && typeof obj === "object") entries.push(obj);
    } catch { /* skip malformed line */ }
  }

  return entries;
}

/**
 * Parse a remote thread file: messages oldest first, each with the wake and confirm receipts that
 * name it. A message first logged as a one-line summary is replaced by its full text when that arrives.
 */
export function parseRemoteThread(raw) {
  if (!raw || typeof raw !== "string") return [];

  return parseRemoteEntries(parseJsonLines(raw));
}

/** `parseRemoteThread` over lines already parsed, so an append re-projects without re-reading JSON. */
export function parseRemoteEntries(entries) {
  const byKey = new Map();
  const receipts = [];

  for (const obj of entries) {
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
      const wake = {
        id: r.id,
        at: Number(r.observedAt) || Number(r.ts) || 0,
        by: r.receipt?.by || null,
        address: r.local?.address || addressOfParticipant(r.receipt?.by) || null,
        name: r.receipt?.byName || r.local?.name || null,
        result: r.receipt?.result || null,
      };

      if (!target.wakes.some((w) => w.id === wake.id)) target.wakes.push(wake);
    } else {
      target.confirms.push({ id: r.id, at: Number(r.ts) || 0, by: r.receipt?.by || null, name: r.receipt?.byName || r.fromName || null });
    }
  }

  messages.sort((x, y) => ((x.ts || 0) - (y.ts || 0)) || ((x.sequence || 0) - (y.sequence || 0)));

  return messages;
}

/**
 * Resumable `parseThread`: finished messages stay in `out` (stable objects, so per-message memos
 * survive appends) and `put`s still waiting for a following message sit in `pendingPuts`.
 * Feeding entries in any number of batches gives exactly what one `parseThread` over all of them gives.
 */
export function createThreadState(homeDir = "") {
  return { homeDir, out: [], pendingPuts: [] };
}

const standalonePutCache = new WeakMap();

function standalonePut(p) {
  let msg = standalonePutCache.get(p);

  if (!msg) {
    msg = {
      ...p,
      text: p.text || (p.attachment?.name ? `Sent file ${p.attachment.name}` : "Sent file"),
      attachments: p.attachment ? [p.attachment] : [],
    };
    standalonePutCache.set(p, msg);
  }

  return msg;
}

export function feedThread(state, entries) {
  for (const entry of entries) {
    if (entry.kind === "put" && entry.attachment) {
      state.pendingPuts.push(entry);
      continue;
    }

    const matching = [];

    for (const p of state.pendingPuts) {
      if (p.from === entry.from && Math.abs((entry.ts || 0) - (p.ts || 0)) <= PUT_MERGE_WINDOW_MS) {
        matching.push(p.attachment);
      } else {
        state.out.push(standalonePut(p));
      }
    }

    state.pendingPuts = [];

    const explicit = [
      ...matching,
      ...(entry.attachment ? [entry.attachment] : []),
    ];

    const seenPaths = new Set();

    for (const a of explicit) {
      if (a?.path) seenPaths.add(a.path);
    }

    const inlineImgs = extractInlineImages(entry.text, state.homeDir).filter((a) => !seenPaths.has(a.path));
    state.out.push({
      ...entry,
      attachments: [...explicit, ...inlineImgs],
    });
  }

  return state;
}

/** The thread as drawn now: a fresh array (so identity marks a change), finished messages first. */
export function threadMessages(state) {
  return state.pendingPuts.length ? [...state.out, ...state.pendingPuts.map(standalonePut)] : state.out.slice();
}

const CURSOR_PROBE = 256;

/** Where an append-only text was consumed up to: its length and a short probe of the text before it. */
export function cursorAt(raw, length) {
  return { length, probe: raw.slice(Math.max(0, length - CURSOR_PROBE), length) };
}

/**
 * The text appended since `cursor`, or null when the file was truncated, rotated or rewritten
 * (shorter, or the probe no longer matches) and must be parsed from the start.
 */
export function appendedSince(cursor, raw) {
  if (!cursor || typeof raw !== "string" || raw.length < cursor.length) return null;

  if (raw.slice(cursor.length - cursor.probe.length, cursor.length) !== cursor.probe) return null;

  return raw.slice(cursor.length);
}

/**
 * Parse the complete lines of a JSONL chunk. A last line without its newline is taken only when it
 * already parses (a file whose writer skipped the final newline); a torn line is left for the next
 * read. `consumed` is how many characters were used.
 */
export function consumeJsonl(text) {
  const nl = text.lastIndexOf("\n");
  const entries = parseJsonLines(nl < 0 ? "" : text.slice(0, nl + 1));
  const rest = text.slice(nl + 1);

  if (!rest.trim()) return { entries, consumed: text.length };

  try {
    const obj = JSON.parse(rest.trim());

    if (obj && typeof obj === "object") {
      entries.push(obj);

      return { entries, consumed: text.length };
    }
  } catch { /* torn line: read it again once it is complete */ }

  return { entries, consumed: nl + 1 };
}

export const EMPTY_MESSAGES = Object.freeze([]);

function emptyThreadEntry(remote, homeDir) {
  return remote
    ? { remote: true, entries: [], messages: EMPTY_MESSAGES }
    : { remote: false, state: createThreadState(homeDir), messages: EMPTY_MESSAGES };
}

/** A new entry with `entries` appended. `base` is never mutated, so a cached entry stays valid. */
function withEntries(base, entries) {
  if (!entries.length) return base;

  if (base.remote) {
    const all = base.entries.concat(entries);

    return { ...base, entries: all, messages: parseRemoteEntries(all) };
  }

  const state = { homeDir: base.state.homeDir, out: base.state.out.slice(), pendingPuts: base.state.pendingPuts.slice() };
  feedThread(state, entries);

  return { ...base, state, messages: threadMessages(state) };
}

/**
 * The cached thread after reading its whole file again (`raw`). Only text appended since `prev` is
 * parsed; a truncated or rewritten file, or a remote/local switch, starts over. Returns `prev` itself
 * when nothing changed, so callers can skip a redraw by identity.
 */
export function nextThreadEntry(prev, raw, { remote = false, homeDir = "" } = {}) {
  const text = typeof raw === "string" ? raw : "";
  const usable = Boolean(prev && !prev.large && prev.remote === remote && prev.cursor);
  const tail = usable ? appendedSince(prev.cursor, text) : null;

  if (tail !== null) {
    if (!tail) return prev;
    const { entries, consumed } = consumeJsonl(tail);
    const length = prev.cursor.length + consumed;

    if (!entries.length && length === prev.cursor.length) return prev;

    return { ...withEntries(prev, entries), cursor: cursorAt(text, length) };
  }

  const { entries, consumed } = consumeJsonl(text);

  return { ...withEntries(emptyThreadEntry(remote, homeDir), entries), cursor: cursorAt(text, consumed) };
}

/**
 * The cached thread of a file too big to read whole (over Herdr's 1 MiB `readTextFile` limit), from
 * `chunk`: with `prev`, the bytes after `prev.byteOffset`; without, the newest lines of the first
 * `size` bytes. `byteOffset` marks the end of what was parsed, so the next read asks for the rest.
 */
export function nextLargeThreadEntry(prev, chunk, size, { remote = false, homeDir = "" } = {}) {
  const text = typeof chunk === "string" ? chunk : "";
  const { entries, consumed } = consumeJsonl(text);

  if (prev && prev.large && prev.remote === remote) {
    const byteOffset = prev.byteOffset + utf8ByteLength(text.slice(0, consumed));

    if (!entries.length && byteOffset === prev.byteOffset) return prev;

    return { ...withEntries(prev, entries), byteOffset };
  }

  const byteOffset = Math.max(0, size - utf8ByteLength(text.slice(consumed)));

  return { ...withEntries(emptyThreadEntry(remote, homeDir), entries), large: true, byteOffset };
}

/** UTF-8 byte length of a JS string (Herdr's JS has no TextEncoder). */
export function utf8ByteLength(s) {
  let n = 0;

  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);

    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);

      if (d >= 0xdc00 && d <= 0xdfff) { n += 4; i++; } else n += 3;
    } else n += 3;
  }

  return n;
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

export function parseChatLink(link) {
  if (!link) return null;

  if (link.kind === "url" && typeof link.url === "string") {
    const m = /^herdr-chat:\/\/([^/?#]+)(?:\/([^/?#]+))?/.exec(link.url);

    if (m) {
      let a, b;

      try {
        a = decodeURIComponent(m[1]);
        b = m[2] ? decodeURIComponent(m[2]) : null;
      } catch {
        return null; // a broken % escape
      }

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
  // Midnights from the calendar: a day is 23 or 25 hours long when the clocks change.
  const midnight = (offset) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();

  return { todayStart: midnight(0), yestStart: midnight(-1), tomorrowStart: midnight(1) };
}

export function formatDayFast(ts, bounds) {
  if (!Number.isFinite(ts) || ts <= 0) return "";

  if (ts >= bounds.todayStart && ts < bounds.tomorrowStart) return "Today";

  if (ts >= bounds.yestStart && ts < bounds.todayStart) return "Yesterday";
  const d = new Date(ts);

  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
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

  if (k === "proj") return { text: "P", tone: "accent" };

  if (k === "clockwork") return { text: "Cw", tone: "ansi3" };

  if (k === "pi") return { text: "π", tone: "ansi5" };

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
