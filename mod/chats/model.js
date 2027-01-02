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
    const seenPaths = new Set(explicit.map((a) => a?.path).filter(Boolean));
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

const SLUG_ACRONYMS = new Map([
  ["ui", "UI"],
  ["ux", "UX"],
  ["api", "API"],
  ["cli", "CLI"],
  ["id", "ID"],
  ["pr", "PR"],
  ["db", "DB"],
  ["mcp", "MCP"],
  ["qa", "QA"],
  ["oom", "OOM"],
  ["hc", "hc"],
  ["pi", "Pi"],
  ["ios", "iOS"],
  ["macos", "macOS"],
  ["ssh", "SSH"],
  ["url", "URL"],
  ["json", "JSON"],
  ["css", "CSS"],
  ["html", "HTML"],
  ["svg", "SVG"],
  ["sdk", "SDK"],
  ["ci", "CI"],
]);

/** Format a lowercase kebab/snake slug (`chat-ui-polish` -> `Chat UI Polish`) while leaving mixed-case names intact. */
export function formatSlugLabel(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return "";
  if (/\s/.test(s) || /[A-Z]/.test(s)) return s;
  const parts = s.split(/[-_]+/).filter(Boolean);
  if (parts.length <= 1) return SLUG_ACRONYMS.get(s.toLowerCase()) || (s[0].toUpperCase() + s.slice(1));
  return parts
    .map((w) => SLUG_ACRONYMS.get(w.toLowerCase()) || (w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

function normalizeNameForCompare(name) {
  return String(name || "")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isRealSlug(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 48 || /\s/.test(s)) return false;
  if (/^(?:crd|tsk|msg)_/i.test(s) || /^\d+$/.test(s)) return false;
  return /^[a-z0-9][a-z0-9._-]*$/i.test(s) && /[a-z]/i.test(s);
}

/** Extract a worker task slug from a preview like `[agent-infra] crd_... (t2x0) [chat-ui-polish] ...` or `[integrate-links] Done...`. */
export function extractWorkerSlugFromPreview(preview) {
  const s = typeof preview === "string" ? preview.trim() : "";
  if (!s) return null;
  // Pattern 1: proj report header with explicit worker tag `[project] crd_... (addr) [worker-slug] ...`
  const afterAddr = /^\[[^\]\n]{1,48}\]\s+(?:crd_[A-Za-z0-9_-]+\s+)?\([a-z0-9][a-z0-9._-]{1,24}\)\s+\[([^\]\n]{1,48})\]/i.exec(s);
  if (afterAddr && isRealSlug(afterAddr[1])) return afterAddr[1].trim();
  // Pattern 2: proj report header WITHOUT worker tag (`[agent-infra] crd_... (t2ww) body`): do not treat project ID as worker name.
  if (/^\[[^\]\n]{1,48}\]\s+(?:crd_[A-Za-z0-9_-]+\s+)?\([a-z0-9][a-z0-9._-]{1,24}\)/i.test(s)) return null;
  // Pattern 3: leading `[worker-slug] body` (ignoring `[from ...]`, `[reply ...]`, `[bot task ...]`).
  const lead = /^\[([^\]\n]{1,48})\]\s+/.exec(s);
  if (lead && isRealSlug(lead[1])) return lead[1].trim();
  return null;
}

/** Extract the worktree branch folder name from a path like `.../dev/worktrees/<repo>/<name>`. */
export function extractWorktreeName(pathStr) {
  const s = typeof pathStr === "string" ? pathStr.trim() : "";
  if (!s) return null;
  const m = /\/worktrees\/[^/]+\/([^/]+)(?:\/|$)/.exec(s);
  if (!m || !m[1] || /^\d+$/.test(m[1])) return null;
  return m[1].trim();
}

function liveTerminalDisplayName(liveTerm) {
  if (!liveTerm || typeof liveTerm !== "object") return null;
  const projTitle =
    (typeof liveTerm.projTitle === "string" && liveTerm.projTitle.trim()) ||
    (typeof liveTerm.labels?.["proj.title"] === "string" && liveTerm.labels["proj.title"].trim()) ||
    (typeof liveTerm.labels?.["project.title"] === "string" && liveTerm.labels["project.title"].trim()) ||
    "";
  if (projTitle) return projTitle;
  const isSubagent = Boolean(liveTerm.isSubagent || liveTerm.parent || liveTerm.labels?.parent || liveTerm.labels?.["project.role"] === "worker");
  const rawName = typeof liveTerm.rawName === "string" ? liveTerm.rawName.trim() : (typeof liveTerm.name === "string" ? liveTerm.name.trim() : "");
  if (isSubagent && rawName && !/^\d+$/.test(rawName) && rawName !== liveTerm.address) {
    return formatSlugLabel(rawName);
  }
  return liveTerm.title || liveTerm.name || null;
}

/**
 * Resolve a peer's display name, recovering clean worker labels for historical threads whose stored
 * `name` inherited the parent Lead's tab title (`peerName === meName`).
 */
export function resolvePeerDisplayName({ peerAddr, storedPeer, livePeer, peerAlive, myAddr, myName, lastPreview }) {
  const initial = peerAlive
    ? (liveTerminalDisplayName(livePeer) || storedPeer?.name || peerAddr)
    : (storedPeer?.name || peerAddr);

  const normInitial = normalizeNameForCompare(initial);
  const normMe = normalizeNameForCompare(myName);
  const collides = Boolean(peerAddr && peerAddr !== myAddr && normMe && normInitial && normInitial === normMe);
  if (!collides) return initial;

  // (a) Live terminal metadata if available and non-colliding.
  const liveCandidate = liveTerminalDisplayName(livePeer);
  if (liveCandidate && normalizeNameForCompare(liveCandidate) !== normMe && liveCandidate !== peerAddr) {
    return liveCandidate;
  }

  // (b) Explicit `[slug]` tag in the thread's preview.
  const slug = extractWorkerSlugFromPreview(lastPreview);
  if (slug) return formatSlugLabel(slug);

  // (c) Worktree folder basename from stored cwd or session path.
  const wt = extractWorktreeName(storedPeer?.cwd) || extractWorktreeName(storedPeer?.sessionId);
  if (wt) return formatSlugLabel(wt);

  // (d) Guaranteed distinct worker fallback.
  return `Worker ${peerAddr}`;
}

export const RELATION_WORKER = "worker";
export const RELATION_PROJECT = "project";
export const RELATION_OTHER = "other";

/** The metadata `peerRelation` reads, from a terminal as Herdr describes it. */
export function projectIdentity(term) {
  const label = (key) => (typeof term?.labels?.[key] === "string" && term.labels[key].trim()) || null;
  return {
    parent: (typeof term?.parent === "string" && term.parent.trim()) || null,
    project: label("project"),
    role: label("project.role")?.toLowerCase() || null,
  };
}

/**
 * How a live peer relates to the focused agent: a `worker` it spawned or that serves its project, someone else
 * in its `project` (its own Lead), or `other` (another project, Chief, a bot, or a terminal that names no project).
 * Reads live metadata only, never names or paths.
 */
export function peerRelation(liveMe, livePeer) {
  if (!liveMe || !livePeer) return RELATION_OTHER;
  if (livePeer.parent && livePeer.parent === liveMe.address) return RELATION_WORKER;
  if (liveMe.parent && liveMe.parent === livePeer.address) return RELATION_PROJECT;
  if (!liveMe.project || liveMe.project !== livePeer.project) return RELATION_OTHER;
  return livePeer.role === "lead" || livePeer.role === "chief" ? RELATION_PROJECT : RELATION_WORKER;
}

/** One 1:1 thread seen from one side (`isA`): who the peer is, whether it is still live, and unread state. */
export function buildPeer(index, thread, isA, liveMap = new Map(), seenMap = {}) {
  const aAddr = thread.aAddress || addressOfParticipant(thread.a);
  const bAddr = thread.bAddress || addressOfParticipant(thread.b);
  const myId = isA ? thread.a : thread.b;
  const myAddr = isA ? aAddr : bAddr;
  const peerId = isA ? thread.b : thread.a;
  const peerAddr = isA ? bAddr : aAddr;
  const storedMe = index.agents?.[myId] || null;
  const liveMe = liveMap.get(myAddr) || null;
  const livePeer = liveMap.get(peerAddr) || null;
  const storedPeer = index.agents?.[peerId] || null;
  const external = isExternalBot(storedPeer);
  const peerAlive = !external && Boolean(livePeer) && participantMatchesLive(peerId, storedPeer, livePeer);
  const status = external ? "external" : peerAlive ? (livePeer.status || "idle") : "exited";
  const myName = liveTerminalDisplayName(liveMe) || storedMe?.name || null;
  const name = external
    ? (storedPeer?.name || peerAddr)
    : resolvePeerDisplayName({
        peerAddr,
        storedPeer,
        livePeer,
        peerAlive,
        myAddr,
        myName,
        lastPreview: thread.lastPreview || "",
      });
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
    relation: peerAlive ? peerRelation(liveMe, livePeer) : RELATION_OTHER,
    count: Number(thread.count) || 0,
    lastAt: Number(thread.lastAt) || 0,
    lastFrom: thread.lastFrom || null,
    lastPreview: thread.lastPreview || "",
    unread,
  };
}

/** Partition a focused agent's peers into active (live / bots) and exited threads. */
export function partitionPeers(peers) {
  const active = [];
  const exited = [];
  for (const p of Array.isArray(peers) ? peers : []) {
    if (p?.exited) exited.push(p);
    else active.push(p);
  }
  return { active, exited };
}

/**
 * The "This agent" list as drawn: this project's chats, other projects', then closed ones; empty sections are left out.
 * An agent with no project and no workers has nothing to split, so its live chats stay one ACTIVE section.
 * Closed chats stay flat: the store keeps no project for a terminal that is gone.
 */
export function peerSections(peers, liveMe = null) {
  const { active, exited } = partitionPeers(peers);
  const mine = active.filter((p) => p.relation === RELATION_WORKER || p.relation === RELATION_PROJECT);
  const others = active.filter((p) => !mine.includes(p));
  const split = mine.length > 0 || Boolean(liveMe?.project);
  return [
    { id: "mine", label: mine.every((p) => p.relation === RELATION_WORKER) ? "WORKERS" : "THIS PROJECT", foldable: true, peers: mine },
    split
      ? { id: "others", label: "OTHER PROJECTS", foldable: true, peers: others }
      : { id: "active", label: "ACTIVE", foldable: false, peers: others },
    { id: "closed", label: "CLOSED", foldable: true, peers: exited },
  ].filter((s) => s.peers.length > 0);
}

/** The peers a cursor can land on, in the order they are drawn: folded sections contribute none. */
export function flattenPeerSections(sections, folded = new Set()) {
  return sections.flatMap((s) => (s.foldable && folded.has(s.id) ? [] : s.peers));
}

/**
 * Default landing view for the "This agent" scope:
 * Never auto-open an Exited worker thread. Only auto-open directly when there is 1 single active peer.
 */
export function defaultPeerLanding(peers) {
  const list = Array.isArray(peers) ? peers : [];
  const { active } = partitionPeers(list);
  if (list.length === 1 && active.length === 1) {
    return { showList: false, threadId: active[0].threadId };
  }
  return { showList: true, threadId: null };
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
  if (k === "proj") return { text: "P", tone: "accent" };
  if (k === "clockwork") return { text: "Cw", tone: "ansi3" };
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
  { id: SCOPE_TERMINAL, label: "This agent" },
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
  const localPairs = local.filter((r) => !r.external && keep(r));
  // Always sort newest-first by lastAt so recent chats never sink below older live pairs.
  localPairs.sort((x, y) => y.lastAt - x.lastAt);
  return {
    filter,
    counts,
    channels: remote.filter((r) => r.kind === "channel" && keep(r)),
    remote: groupByActor([...remote.filter((r) => r.kind === "dm"), ...local.filter((r) => r.external)].filter(keep)),
    local: localPairs,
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
  const transport = message.transport || (toBot ? "grokbot-webhook" : "hc");
  const meta = message.meta && typeof message.meta === "object" ? message.meta : {};
  return [
    { label: "transport", value: transport },
    { label: "boundary", value: boundaryLabel(fromBot ? "ext->local" : toBot ? "local->ext" : "local<->local") },
    { label: "conversation", value: joinDot("local", thread?.id) },
    { label: "kind", value: message.kind || "message" },
    { label: "from", value: joinDot(message.fromName, message.fromProgram, message.from) || "—", terminal: fromBot ? null : (message.fromAddress || null) },
    { label: "to", value: joinDot(message.toName, message.toProgram, message.to) || "—", terminal: toBot ? null : (message.toAddress || null) },
    ...(index?.agents?.[message.from]?.sessionId ? [{ label: "session", value: index.agents[message.from].sessionId }] : []),
    ...[["project", meta.project], ["task", meta.taskId], ["card", meta.cardId], ["channel", meta.channel]]
      .filter(([, value]) => value)
      .map(([label, value]) => ({ label, value: String(value) })),
    { label: "event", value: message.id ? localEventId(transport, String(message.id)) : "—" },
  ];
}

// ---------------------------------------------------------------------------------------------
// Presentation helpers: structured message parsing, burst grouping, relative time, header model
// ---------------------------------------------------------------------------------------------

export const BURST_WINDOW_MS = 180_000;
export const LONG_MSG_CHARS = 360;
export const LONG_MSG_LINES = 6;

const STATUS_SPEC = {
  done: { label: "done", tone: "done" },
  pass: { label: "pass", tone: "done" },
  passed: { label: "passed", tone: "done" },
  ok: { label: "ok", tone: "done" },
  completed: { label: "done", tone: "done" },
  shipped: { label: "shipped", tone: "done" },
  "needs-iury": { label: "needs-iury", tone: "warn" },
  needs_iury: { label: "needs-iury", tone: "warn" },
  "needs-human": { label: "needs-human", tone: "warn" },
  in_review: { label: "in review", tone: "warn" },
  "in-review": { label: "in review", tone: "warn" },
  review: { label: "review", tone: "warn" },
  waiting: { label: "waiting", tone: "warn" },
  blocked: { label: "blocked", tone: "danger" },
  error: { label: "error", tone: "danger" },
  failed: { label: "failed", tone: "danger" },
  fail: { label: "fail", tone: "danger" },
  working: { label: "working", tone: "info" },
  in_progress: { label: "in progress", tone: "info" },
  "in-progress": { label: "in progress", tone: "info" },
  running: { label: "running", tone: "info" },
  started: { label: "started", tone: "info" },
};

const PROSE_COLON_WORDS = new Set([
  "note", "summary", "status", "error", "warning", "update", "result",
  "details", "context", "next", "todo", "fix", "issue", "reason", "tip",
]);

function normalizeStatusToken(raw) {
  if (!raw || typeof raw !== "string") return null;
  const hit = STATUS_SPEC[raw.trim().toLowerCase()];
  return hit ? { status: hit.label, statusTone: hit.tone } : null;
}

function splitOptionalSenderPrefix(rest) {
  const m = /^([^:\n/]{2,40}):\s+([\s\S]+)$/.exec(rest);
  if (!m) return { senderLabel: null, body: rest };
  const candidate = m[1].trim();
  const body = m[2].trim();
  if (!candidate || !body) return { senderLabel: null, body: rest };
  if (/^https?$/i.test(candidate) || PROSE_COLON_WORDS.has(candidate.toLowerCase())) {
    return { senderLabel: null, body: rest };
  }
  // Must look like a sender name (at most 5 words, no trailing punctuation like ';', '(', or URLs).
  if (candidate.split(/\s+/).length > 5 || /[;{}[\]()<>]/.test(candidate)) {
    return { senderLabel: null, body: rest };
  }
  return { senderLabel: candidate, body };
}

// A leading `[bracket]` followed by whitespace, never a `[label](url)` markdown link.
const TAG_HEAD_RE = /^\[([^\]\n]{1,96})\]\s+([\s\S]+)$/;
// A reply that says where its request came from outgrows that limit, so this exact shape alone may run to 240 characters.
const ORIGIN_REPLY_RE = /^\[(?=[^\]\n]{1,240}\])(reply [^\s\]]+ task:[^\s\]]+ origin:[A-Za-z0-9][A-Za-z0-9._:/@-]{0,63} status:[A-Za-z_-]+)\]\s+([\s\S]+)$/;

/**
 * Parse structured agent report/status prefixes while preserving plain conversational messages untouched.
 * Handles:
 * - `[topic-slug] done|needs-iury|blocked|working|in_progress|in_review Sender: body`
 * - `[reply proj task:slug origin:tag status:done] body` (`origin:` optional, not shown) / `[from chief task:slug card:crd_...] body`
 * - `[fyi from chief card:crd_...] body`
 * - `[crew reviewer run:crun_... ...] body` / `[crew follow-up crun_...] body`
 * - `[agent-infra] crd_... (t2ws) body`
 * - `[bot task id] body`
 */
export function parseStructuredMessage(text) {
  const raw = typeof text === "string" ? text : "";
  const plain = { structured: false, tag: null, status: null, statusTone: null, senderLabel: null, cardId: null, body: raw };
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[")) return plain;

  const head = TAG_HEAD_RE.exec(trimmed) || ORIGIN_REPLY_RE.exec(trimmed);
  if (!head) return plain;
  const bracket = head[1].trim();
  let rest = head[2].trim();
  if (!bracket || !rest) return plain;

  // Pattern E: `[crew <role> run:<id> ...]` and `[crew follow-up <id>]`: name the role, not the run.
  const crew = /^crew\s+(?:(follow-up)\s+\S+$|(\S+)\s+(?:\S+\s+)*?run:\S+)/i.exec(bracket);
  if (crew) return { ...plain, structured: true, tag: `crew ${crew[1] || crew[2]}`, body: rest };

  // Pattern B: `[reply agent-infra task:slug status:done]`, `[from chief task:slug card:crd_...]` or `[fyi from chief ...]`
  if (/^(?:reply|(?:fyi\s+)?from)\s+/i.test(bracket)) {
    const tokens = bracket.replace(/^fyi\s+/i, "").split(/\s+/);
    let tag = null;
    let status = null;
    let statusTone = null;
    let cardId = null;
    let origin = null;
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.startsWith("task:")) tag = tok.slice(5) || tag;
      else if (tok.startsWith("status:")) {
        const st = normalizeStatusToken(tok.slice(7));
        if (st) { status = st.status; statusTone = st.statusTone; }
      } else if (tok.startsWith("card:")) cardId = tok.slice(5) || cardId;
      else if (!origin) origin = tok;
    }
    return {
      structured: true,
      tag: tag || origin || bracket,
      status,
      statusTone,
      senderLabel: null,
      cardId,
      body: rest,
    };
  }

  // Only treat single-bracket prefixes as structured tags if the bracket is identifier/task-like (<= 48 chars, <= 4 words).
  if (bracket.length > 48 || bracket.split(/\s+/).length > 4 || /[`"'<>()]/.test(bracket)) {
    return plain;
  }

  // Pattern C: `[agent-infra] crd_... (t2ws) body` or `[agent-infra] (t2ws) body`
  const cardMatch = /^(crd_[A-Za-z0-9_-]+)\s+([\s\S]+)$/.exec(rest);
  let cardId = null;
  if (cardMatch) {
    cardId = cardMatch[1];
    rest = cardMatch[2].trim();
  }
  const termMatch = /^\(([a-z0-9][a-z0-9._-]{1,24})\)\s+([\s\S]+)$/i.exec(rest);
  if (cardId || termMatch) {
    const senderLabel = termMatch ? termMatch[1] : null;
    const afterTerm = termMatch ? termMatch[2].trim() : rest;
    const firstWord = /^([A-Za-z][A-Za-z0-9_-]{1,18})\s+([\s\S]+)$/.exec(afterTerm);
    const st = firstWord ? normalizeStatusToken(firstWord[1]) : null;
    return {
      structured: true,
      tag: bracket,
      status: st ? st.status : null,
      statusTone: st ? st.statusTone : null,
      senderLabel,
      cardId,
      body: st ? firstWord[2].trim() : afterTerm,
    };
  }

  // Pattern A: `[topic-slug] done|needs-iury|blocked|working|... [Sender:] body`
  const stMatch = /^([A-Za-z][A-Za-z0-9_-]{1,18})\s+([\s\S]+)$/.exec(rest);
  if (stMatch) {
    const st = normalizeStatusToken(stMatch[1]);
    if (st) {
      const afterSt = stMatch[2].trim();
      const { senderLabel, body } = splitOptionalSenderPrefix(afterSt);
      return {
        structured: true,
        tag: bracket,
        status: st.status,
        statusTone: st.statusTone,
        senderLabel,
        cardId: null,
        body,
      };
    }
  }

  // Pattern D: `[bot task id] body` or `[topic-slug] Sender: body`
  const { senderLabel, body } = splitOptionalSenderPrefix(rest);
  return {
    structured: true,
    tag: bracket,
    status: null,
    statusTone: null,
    senderLabel,
    cardId: null,
    body,
  };
}

/**
 * A string that changes whenever anything peer resolution reads from the live terminal map changes,
 * so derived lists can be reused while it stays the same.
 */
export function liveFingerprint(liveMap) {
  const parts = [];
  for (const [addr, l] of liveMap || []) {
    const prog = l?.program;
    parts.push([
      addr, l?.name, l?.title, l?.projTitle, l?.isSubagent ? 1 : 0, l?.rawName, l?.status, l?.isShell ? 1 : 0,
      l?.isAgent ? 1 : 0, l?.parent, l?.project, l?.role, l?.turn, l?.sessionId, l?.fgPid, l?.programKey,
      prog ? `${prog.key ?? ""}:${prog.icon ?? ""}:${prog.tint ? 1 : 0}:${prog.agent ? 1 : 0}:${prog.shell ? 1 : 0}` : "",
    ].join("\u0001"));
  }
  return parts.join("\u0002");
}

/** Exact fingerprint of the `chats.seen` map. `shared()` hands back a fresh copy on every call. */
export function seenFingerprint(seen) {
  if (!seen || typeof seen !== "object") return "";
  let s = "";
  for (const k in seen) s += `${k}=${seen[k]};`;
  return s;
}

const messageViews = new WeakMap();

/**
 * What drawing a message needs from its text, worked out once per message object: the structured
 * prefix, the body, its clip, and (lazily) the typography blocks of the clipped and full body.
 * Messages are immutable once parsed, so the memo lives as long as the message does.
 */
export function messageView(m) {
  if (!m || typeof m !== "object") return null;
  let v = messageViews.get(m);
  if (v) return v;
  const text = typeof m.text === "string" ? m.text : "";
  const parsed = parseStructuredMessage(text);
  const bodyText = parsed.structured ? parsed.body : text;
  const clip = clipLongMessage(bodyText);
  let previewBlocks = null;
  let fullBlocks = null;
  v = {
    parsed,
    bodyText,
    clip,
    blocks(expanded) {
      if (!clip.truncated || expanded) return fullBlocks ?? (fullBlocks = parseMessageBlocks(clip.full));
      return previewBlocks ?? (previewBlocks = parseMessageBlocks(clip.preview));
    },
  };
  messageViews.set(m, v);
  return v;
}

const previewMemo = new Map();

/** `cleanPreview` behind a small LRU: list rows redraw the same few hundred previews on every paint. */
export function cleanPreviewMemo(text) {
  const key = typeof text === "string" ? text : String(text ?? "");
  const hit = previewMemo.get(key);
  if (hit) return hit;
  const v = cleanPreview(key);
  previewMemo.set(key, v);
  if (previewMemo.size > 1024) previewMemo.delete(previewMemo.keys().next().value);
  return v;
}

/** Clean list-row preview from potentially structured agent text without mutating stored row fields. */
export function cleanPreview(text) {
  const parsed = parseStructuredMessage(text);
  const body = (parsed.body || "").replace(/\s+/g, " ").trim();
  return {
    text: body || String(text || "").replace(/\s+/g, " ").trim(),
    tag: parsed.tag,
    status: parsed.status,
    statusTone: parsed.statusTone,
  };
}

/** True when `curr` continues a consecutive sender burst from `prev` within `windowMs` on the same calendar day. */
export function isSameSenderBurst(prev, curr, bounds, windowMs = BURST_WINDOW_MS) {
  if (!prev || !curr) return false;
  if (formatDayFast(prev.ts, bounds) !== formatDayFast(curr.ts, bounds)) return false;
  if (Boolean(prev.outbound) !== Boolean(curr.outbound)) return false;
  const prevSender = prev.from || prev.fromName || "";
  const currSender = curr.from || curr.fromName || "";
  if (!prevSender || prevSender !== currSender) return false;
  if (Math.abs((Number(curr.ts) || 0) - (Number(prev.ts) || 0)) >= windowMs) return false;
  if (Array.isArray(prev.wakes) && prev.wakes.length > 0) return false;
  return true;
}

/** Annotate a message slice with day-break flags and consecutive sender burst boundaries. */
export function annotateMessageBursts(messages, bounds, windowMs = BURST_WINDOW_MS) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const days = messages.map((m) => formatDayFast(m.ts, bounds));
  const out = [];
  let lastDay = "";
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const day = days[i];
    const dayBreak = Boolean(day && day !== lastDay);
    if (dayBreak) lastDay = day;
    const prev = i > 0 ? messages[i - 1] : null;
    const next = i + 1 < messages.length ? messages[i + 1] : null;
    const sameAsPrev = !dayBreak && isSameSenderBurst(prev, m, bounds, windowMs);
    const sameAsNext = Boolean(next) && days[i + 1] === day && isSameSenderBurst(m, next, bounds, windowMs);
    out.push({
      message: m,
      day,
      dayBreak,
      sameAsPrev,
      sameAsNext,
      isFirstInBurst: !sameAsPrev,
      isLastInBurst: !sameAsNext,
    });
  }
  return out;
}

/** Clip very long message bodies cleanly on line/word boundaries so the UI can offer Show full / Collapse. */
export function clipLongMessage(text, { maxChars = LONG_MSG_CHARS, maxLines = LONG_MSG_LINES } = {}) {
  const full = typeof text === "string" ? text : "";
  const lines = full.split("\n");
  if (full.length <= maxChars && lines.length <= maxLines) {
    return { truncated: false, preview: full, full, totalLines: lines.length, hiddenLines: 0, hiddenChars: 0 };
  }
  let candidate = lines.length > maxLines ? lines.slice(0, maxLines).join("\n") : full;
  if (candidate.length > maxChars) {
    const slice = candidate.slice(0, maxChars);
    const breakAt = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(" "));
    candidate = (breakAt > maxChars * 0.65 ? slice.slice(0, breakAt) : slice).replace(/[,;:\s]+$/, "");
  } else {
    candidate = candidate.replace(/\s+$/, "");
  }
  const hiddenChars = Math.max(0, full.length - candidate.length);
  const hiddenLines = Math.max(0, lines.length - candidate.split("\n").length);
  return {
    truncated: hiddenChars > 12 || hiddenLines > 0,
    preview: `${candidate}…`,
    full,
    totalLines: lines.length,
    hiddenLines,
    hiddenChars,
  };
}

function isSectionHeadingLine(trimmed) {
  if (!trimmed || trimmed.length > 84) return false;
  if (/^#{1,4}\s+\S/.test(trimmed)) return true;
  if (!trimmed.endsWith(":")) return false;
  if (/^[-*•]\s/.test(trimmed) || /^\d+\.\s/.test(trimmed)) return false;
  if (/:\/\//.test(trimmed) || /\.\s/.test(trimmed)) return false;
  // Require at least one letter so bare timestamps or symbols don't become headings.
  return /[A-Za-z]/.test(trimmed);
}

/**
 * Parse a message body into structured typography blocks:
 * - `{ kind: "heading", text }` (markdown `# ...` or standalone `Section label:` lines)
 * - `{ kind: "bullets", items: string[] }` (`- ...`, `* ...`, `• ...`)
 * - `{ kind: "ordered", items: { num: string, text: string }[] }` (`1. ...`)
 * - `{ kind: "paragraph", text }`
 */
export function parseMessageBlocks(text) {
  const raw = typeof text === "string" ? text : "";
  if (!raw.trim()) return [];
  const blocks = [];
  let para = [];
  let bullets = [];
  let ordered = [];

  const flushPara = () => {
    if (!para.length) return;
    blocks.push({ kind: "paragraph", text: para.join("\n") });
    para = [];
  };
  const flushBullets = () => {
    if (!bullets.length) return;
    blocks.push({ kind: "bullets", items: bullets });
    bullets = [];
  };
  const flushOrdered = () => {
    if (!ordered.length) return;
    blocks.push({ kind: "ordered", items: ordered });
    ordered = [];
  };
  const flushAll = () => { flushPara(); flushBullets(); flushOrdered(); };

  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushAll();
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.+)$/.exec(line);
    if (bullet) {
      flushPara();
      flushOrdered();
      bullets.push(bullet[1].trim());
      continue;
    }
    const num = /^\s*(\d+)\.\s+(.+)$/.exec(line);
    if (num) {
      flushPara();
      flushBullets();
      ordered.push({ num: num[1], text: num[2].trim() });
      continue;
    }
    if (isSectionHeadingLine(trimmed)) {
      flushAll();
      blocks.push({ kind: "heading", text: trimmed.replace(/^#{1,4}\s+/, "") });
      continue;
    }
    flushBullets();
    flushOrdered();
    para.push(line);
  }
  flushAll();
  return blocks;
}

/** Compact relative timestamp for list rows (`now`, `4m`, `2h`, `Yesterday`, `Dec 12`). */
export function formatRelativeTime(ts, now = Date.now()) {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const diff = now - ts;
  if (diff >= 0 && diff < 60_000) return "now";
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  const bounds = dayBounds(now);
  if (ts >= bounds.todayStart && ts < bounds.tomorrowStart) {
    return diff >= 0 ? `${Math.max(1, Math.floor(diff / 3_600_000))}h` : formatClock(ts);
  }
  return formatDayFast(ts, bounds);
}

/** Human-readable harness label for list and header chips. */
export function programDisplayLabel(programKey) {
  const norm = normalizeProgram(programKey);
  if (!norm) return null;
  if (norm === "grokbot" || norm.startsWith("grokbot:")) return "Bot";
  if (norm === "pi") return "Pi";
  if (norm === "claude") return "Claude";
  if (norm === "codex") return "Codex";
  if (norm === "agy") return "Agy";
  if (norm === "cursor") return "Cursor";
  if (norm === "opencode") return "OpenCode";
  if (norm === "human") return "Direct";
  return norm.slice(0, 1).toUpperCase() + norm.slice(1);
}

/** Subtle transport/actor chip label for a My Computer list row (`TalkTo`, `Bot`, `Pi`, etc.). */
export function transportChipLabel(row) {
  if (!row) return null;
  if (row.transport === "talkto") return "TalkTo";
  if (row.transport === "grokbot-webhook" || row.external) return "Bot";
  return programDisplayLabel(row.peer?.peerProgram || row.me?.programKey) || "hc";
}

/** Unified header view-model for any open thread (remote channel/DM, local/bot pair, or terminal peer). */
export function threadHeaderMeta({ mode, row = null, thread = null, me = null, peer = null, jump = null, live = null }) {
  if (mode === "remote" && row) {
    const channel = row.kind === "channel";
    const metaParts = channel
      ? [thread?.serverName, row.memberCount ? `${row.memberCount} seen` : null, boundaryLabel(row.boundary)]
      : [boundaryLabel(row.boundary), row.agentType || "TalkTo", thread?.serverName];
    return {
      title: row.title,
      pairTitle: null,
      subtitle: metaParts.filter(Boolean).join(" · "),
      readOnly: true,
      readOnlyNote: "Read-only · passive capture",
      jumpAddress: jump?.live ? jump.address : null,
      canPeek: false,
      canBack: true,
    };
  }
  const activePeer = peer || row?.peer || null;
  const activeMe = me || row?.me || null;
  const external = Boolean(activePeer?.external || row?.external);
  const closed = Boolean(activePeer?.exited);
  const peerLiveNow = Boolean(
    activePeer &&
    !closed &&
    !external &&
    activePeer.peerAddress &&
    activePeer.peerAddress !== "human" &&
    (!live || live.has(activePeer.peerAddress)),
  );
  const boundary = row?.boundary || (external ? "local→ext" : "local↔local");
  const kindLabel = activePeer?.peerAddress === "human" ? "Direct" : external ? "Bot" : closed ? "Closed" : "Local hc";
  const subtitle = [boundaryLabel(boundary), kindLabel].filter(Boolean).join(" · ");
  // Only expose jump/peek when the target peer terminal is actually live right now (never for closed workers or bots).
  const jumpAddress = peerLiveNow ? activePeer.peerAddress : null;
  const peerAddressTag =
    !external && activePeer?.peerAddress && activePeer.peerAddress !== "human" && activePeer.peerAddress !== activePeer.peerName
      ? activePeer.peerAddress
      : null;
  return {
    title: activePeer ? `${activeMe?.name || ""} ⇄ ${activePeer.peerName}`.trim() : (row?.title || "Chat"),
    pairTitle: activeMe && activePeer ? { left: activeMe.name, right: activePeer.peerName, rightAddress: peerAddressTag } : null,
    subtitle,
    readOnly: external || closed,
    readOnlyNote: external ? "Read-only · passive capture" : closed ? "Read-only · closed session" : null,
    jumpAddress,
    canPeek: peerLiveNow,
    canBack: true,
  };
}
