import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  TRANSPORTS,
  appendCanonicalEvent,
  hasEventId,
  normalizeEvent,
  sanitizeMeta,
  talktoHeldEventId,
  talktoThreadId,
} from "./events.mjs";

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tiff", ".svg"]);
const LOCK_STALE_MS = 5_000;
const LOCK_MAX_WAIT_MS = 800;

export function defaultStoreDir(env = process.env) {
  return env.HERDR_CHATS_DIR || path.join(os.homedir(), ".local", "state", "herdr-chats");
}

export function sanitizeId(id) {
  return String(id || "unknown").trim().replace(/[^a-zA-Z0-9.@_-]+/g, "_");
}

export function participantIdFor(address, fgPid) {
  const addr = String(address || "human").trim() || "human";

  if (addr === "human") return "human";
  const pid = Number(fgPid);

  if (Number.isInteger(pid) && pid > 0) return `${addr}@${pid}`;

  return addr;
}

export function addressOfParticipant(id) {
  const s = String(id || "");
  const at = s.indexOf("@");

  return at >= 0 ? s.slice(0, at) : s;
}

export function pairIdFor(a, b) {
  const [x, y] = [String(a || "human"), String(b || "unknown")].sort((l, r) => l.localeCompare(r));

  return `${sanitizeId(x)}--${sanitizeId(y)}`;
}

/**
 * Parse `hc send` or `hc put` argv (arguments after `hc`).
 * Returns null if not a loggable send/put invocation (e.g. `--help`).
 */
export function parseHcArgs(argv) {
  if (!Array.isArray(argv) || argv.length === 0) return null;
  let i = 0;

  while (i < argv.length && argv[i].startsWith("-")) {
    const f = argv[i];

    if (f === "-h" || f === "--help" || f === "-V" || f === "--version") return null;
    i++;
  }

  const sub = argv[i];

  if (sub !== "send" && sub !== "put") return null;
  i++;

  const pos = [];
  let force = false;
  let wait = false;
  let ifStatus = null;
  let afterDoubleDash = false;

  for (; i < argv.length; i++) {
    const a = argv[i];

    if (!afterDoubleDash && a === "--") {
      afterDoubleDash = true;
      continue;
    }

    if (!afterDoubleDash && a.startsWith("-")) {
      if (a === "-h" || a === "--help") return null;

      if (a === "--force") { force = true; continue; }

      if (a === "--wait") { wait = true; continue; }

      if (a === "--json") continue;

      if (a === "--if" || a === "--timeout") {
        if (a === "--if" && i + 1 < argv.length) ifStatus = argv[i + 1];
        i++;
        continue;
      }

      if (a.startsWith("--if=")) { ifStatus = a.slice(5); continue; }

      if (a.startsWith("--timeout=")) continue;
      continue;
    }

    pos.push(a);
  }

  if (sub === "send") {
    if (pos.length < 2) return null;

    return {
      kind: "message",
      target: pos[0],
      text: pos.slice(1).join(" "),
      flags: { force, wait, ifStatus },
    };
  }

  if (sub === "put") {
    if (pos.length < 2) return null;

    return {
      kind: "put",
      target: pos[0],
      filePath: pos[1],
    };
  }

  return null;
}

export function previewText(text, max = 140) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();

  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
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

function isRealTerminalName(name, address) {
  if (!name) return false;

  if (/^\d+$/.test(name)) return false;

  if (address && name === address) return false;

  return true;
}

function whereTail(labels) {
  const where = typeof labels?.where === "string" ? labels.where.trim() : "";

  if (!where) return "";
  const parts = where.split(" / ").map((s) => s.trim()).filter(Boolean);

  return parts[parts.length - 1] || "";
}

/**
 * Derive a clean display name from `hc get --json` output.
 * Priority:
 * 1. `labels["proj.title"]` / `labels["project.title"]` (works for both Leads and workers)
 * 2. Subagent (`parent` / `labels.parent` / `project.role=worker`) or slug-like `info.name` BEFORE `where`
 *    (because spawned subagents inherit their parent's tab title in `where`)
 * 3. `labels.where` tail for top-level / standalone tabs
 * 4. `info.name`, `info.title`, `info.address`, `fallback`
 */
export function cleanDisplayName(info, fallback) {
  if (!info || typeof info !== "object") return fallback;
  const labels = info.labels && typeof info.labels === "object" ? info.labels : null;

  const projTitle =
    (typeof labels?.["proj.title"] === "string" && labels["proj.title"].trim()) ||
    (typeof labels?.["project.title"] === "string" && labels["project.title"].trim()) ||
    "";

  if (projTitle) return projTitle;

  const isSubagent = Boolean(info.parent || labels?.parent || labels?.["project.role"] === "worker");
  const rawName = typeof info.name === "string" ? info.name.trim() : "";
  const realName = isRealTerminalName(rawName, info.address);
  const tail = whereTail(labels);

  if (isSubagent) {
    if (realName) return formatSlugLabel(rawName);

    return info.address || fallback;
  }

  if (realName && (/[-_]/.test(rawName) || !tail)) return rawName;

  if (tail) return tail;

  if (realName) return rawName;

  if (typeof info.title === "string" && info.title.trim()) return info.title.trim();

  return info.address || fallback;
}

export function describeAttachment(filePath) {
  const resolved = path.resolve(filePath);
  const name = path.basename(resolved);
  const ext = path.extname(name).toLowerCase();
  let size = null;

  try {
    size = fs.statSync(resolved).size;
  } catch { /* file may not be local or already moved */ }

  return {
    path: resolved,
    name,
    size,
    isImage: IMAGE_EXTS.has(ext),
  };
}

const plainObject = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

/** The index, empty when it is missing or corrupt. Throws when it exists but can't be read, so no writer replaces it. */
export function readIndex(storeDir) {
  let raw = "";

  try {
    raw = fs.readFileSync(path.join(storeDir, "index.json"), "utf8");
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }

  try {
    const parsed = JSON.parse(raw);

    if (parsed && typeof parsed === "object") {
      return {
        version: 1,
        updatedAt: Number(parsed.updatedAt) || 0,
        agents: plainObject(parsed.agents),
        threads: plainObject(parsed.threads),
      };
    }
  } catch { /* missing or corrupt -> fresh index */ }

  return { version: 1, updatedAt: 0, agents: {}, threads: {} };
}

function sleepMs(ms) {
  const sab = new SharedArrayBuffer(4);
  const arr = new Int32Array(sab);
  Atomics.wait(arr, 0, 0, ms);
}

export function withIndexLock(storeDir, fn) {
  fs.mkdirSync(storeDir, { recursive: true });
  const lockPath = path.join(storeDir, ".index.lock");
  const deadline = Date.now() + LOCK_MAX_WAIT_MS;
  let fd = null;
  let mine = null;

  while (Date.now() < deadline) {
    try {
      fd = fs.openSync(lockPath, "wx");
      mine = fs.fstatSync(fd).ino;
      fs.writeSync(fd, `${process.pid}\n`);
      break;
    } catch (err) {
      if (err?.code !== "EEXIST") break;

      try {
        const st = fs.statSync(lockPath);

        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch { /* released between checks */ }

      sleepMs(8);
    }
  }

  try {
    return fn();
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }

      // Someone may have broken this lock as stale and now hold their own.
      try { if (fs.statSync(lockPath).ino === mine) fs.unlinkSync(lockPath); } catch { /* ignore */ }
    }
  }
}

const isBotProgram = (program) => {
  const p = String(program || "").trim().toLowerCase();

  return p === "grokbot" || p.startsWith("grokbot:");
};

/** Transport and boundary of a 1:1 record: a bot endpoint makes it cross the machine boundary. */
export function classifyLocal(entry, record) {
  const fromBot = isBotProgram(record.fromProgram);
  const toBot = isBotProgram(record.toProgram);
  const boundary = entry.boundary || (fromBot ? "ext->local" : toBot ? "local->ext" : "local<->local");
  const transport = TRANSPORTS.includes(entry.transport) ? entry.transport : (toBot ? "grokbot-webhook" : "hc");

  return { transport, boundary };
}

/** Canonical event ID of a 1:1 record. An ID that already names its source keeps it. */
function localEventId(transport, id) {
  if (/^[a-z][a-z0-9-]*:/i.test(id)) return id;
  const prefix = transport === "grokbot-webhook" ? "gb" : transport.startsWith("proj-") ? "proj" : "hc";

  return `${prefix}:${id}`;
}

function canonicalFromLocal(entry, record, pairId) {
  const { transport, boundary } = classifyLocal(entry, record);
  const fromBot = isBotProgram(record.fromProgram);
  const toBot = isBotProgram(record.toProgram);
  // `local` names the terminal on this Mac: the sender, unless the sender is the external side.
  const side = fromBot && !toBot ? "to" : "from";

  return {
    id: localEventId(transport, record.id),
    ts: record.ts,
    observedAt: record.ts,
    transport,
    kind: record.kind === "put" ? "put" : "message",
    boundary,
    from: { id: record.from, name: record.fromName, address: record.fromAddress, program: record.fromProgram },
    to: { id: record.to, name: record.toName, address: record.toAddress, program: record.toProgram },
    conversation: { type: "local", id: pairId, name: null },
    remote: null,
    local: {
      address: record[`${side}Address`],
      fgPid: record[`${side}FgPid`],
      sessionId: entry[`${side}SessionId`],
      name: record[`${side}Name`],
      program: record[`${side}Program`],
      cwd: entry[`${side}Cwd`],
    },
    receipt: null,
    text: record.text,
    meta: record.meta,
    attachment: record.attachment || undefined,
  };
}

/**
 * Append one 1:1 message to its thread, the canonical log and the index. With `dedupe`, an
 * `entry.id` already logged that way is skipped and nothing is written.
 */
export function appendEvent(storeDir, entry, { dedupe = false } = {}) {
  const threadsDir = path.join(storeDir, "threads");
  fs.mkdirSync(threadsDir, { recursive: true });

  const ts = Number(entry.ts) || Date.now();
  const fromAddress = addressOfParticipant(entry.fromAddress || entry.from || "human");
  const toAddress = addressOfParticipant(entry.toAddress || entry.to || "unknown");
  const fromId = entry.fromId || participantIdFor(fromAddress, entry.fromFgPid);
  const toId = entry.toId || participantIdFor(toAddress, entry.toFgPid);
  const pid = pairIdFor(fromId, toId);
  const id = entry.id ? String(entry.id) : `m_${ts}_${Math.random().toString(36).slice(2, 6)}`;

  const record = {
    id,
    ts,
    from: fromId,
    fromAddress,
    fromFgPid: Number.isInteger(Number(entry.fromFgPid)) && Number(entry.fromFgPid) > 0 ? Number(entry.fromFgPid) : null,
    fromName: entry.fromName || fromAddress,
    fromProgram: entry.fromProgram || null,
    to: toId,
    toAddress,
    toFgPid: Number.isInteger(Number(entry.toFgPid)) && Number(entry.toFgPid) > 0 ? Number(entry.toFgPid) : null,
    toName: entry.toName || toAddress,
    toProgram: entry.toProgram || null,
    kind: entry.kind || "message",
    text: entry.text ?? "",
    attachment: entry.attachment || null,
  };

  if (TRANSPORTS.includes(entry.transport)) record.transport = entry.transport;
  const meta = sanitizeMeta(entry.meta);

  if (meta) record.meta = meta;

  const threadPath = path.join(threadsDir, `${pid}.jsonl`);
  const canonical = canonicalFromLocal(entry, record, pid);
  const once = Boolean(dedupe && entry.id);

  const appended = withIndexLock(storeDir, () => {
    if (once && hasEventId(storeDir, canonical.id)) return false;
    fs.appendFileSync(threadPath, `${JSON.stringify(record)}\n`, "utf8");

    // Canonical log first-class copy. Never let it break the projections older readers depend on.
    try {
      appendCanonicalEvent(storeDir, canonical, { dedupe: once });
    } catch { /* events/ is additive */ }

    const idx = readIndex(storeDir);
    idx.updatedAt = Math.max(idx.updatedAt, ts);

    if (fromId !== "human") {
      const prevFrom = idx.agents[fromId] || {};
      idx.agents[fromId] = {
        ...prevFrom,
        id: fromId,
        address: fromAddress,
        fgPid: record.fromFgPid ?? prevFrom.fgPid ?? null,
        sessionId: entry.fromSessionId || prevFrom.sessionId || null,
        name: record.fromName,
        program: record.fromProgram || prevFrom.program || null,
        cwd: entry.fromCwd || prevFrom.cwd || null,
        turn: Number.isFinite(Number(entry.fromTurn)) ? Math.max(Number(prevFrom.turn) || 0, Number(entry.fromTurn)) : (prevFrom.turn ?? null),
        lastSeen: ts,
      };
    }

    const prevTo = idx.agents[toId] || {};
    idx.agents[toId] = {
      ...prevTo,
      id: toId,
      address: toAddress,
      fgPid: record.toFgPid ?? prevTo.fgPid ?? null,
      sessionId: entry.toSessionId || prevTo.sessionId || null,
      name: record.toName,
      program: record.toProgram || prevTo.program || null,
      cwd: entry.toCwd || prevTo.cwd || null,
      turn: Number.isFinite(Number(entry.toTurn)) ? Math.max(Number(prevTo.turn) || 0, Number(entry.toTurn)) : (prevTo.turn ?? null),
      lastSeen: ts,
    };

    const prev = idx.threads[pid];
    const [a, b] = [fromId, toId].sort((l, r) => l.localeCompare(r));
    const aAddress = a === fromId ? fromAddress : toAddress;
    const bAddress = b === fromId ? fromAddress : toAddress;

    const snippet = record.kind === "put" && record.attachment
      ? `Attached ${record.attachment.name}`
      : previewText(record.text);

    idx.threads[pid] = {
      id: pid,
      a,
      b,
      aAddress,
      bAddress,
      count: (prev?.count || 0) + 1,
      lastAt: Math.max(prev?.lastAt || 0, ts),
      lastFrom: fromId,
      lastTo: toId,
      lastKind: record.kind,
      lastPreview: snippet,
      lastTransport: canonical.transport,
    };
    writeIndex(storeDir, idx);

    return true;
  });

  return { pairId: pid, record, threadPath, appended };
}

const MAX_MEMBERS = 24;

function writeIndex(storeDir, idx) {
  const tmp = path.join(storeDir, `.index.json.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`);
  fs.writeFileSync(tmp, JSON.stringify(idx), "utf8");
  fs.renameSync(tmp, path.join(storeDir, "index.json"));
}

function mergeMember(members, actor) {
  if (!actor || (!actor.id && !actor.name)) return members;
  const list = Array.isArray(members) ? members.slice() : [];
  const at = list.findIndex((m) => (actor.id && m.id === actor.id) || (!m.id && m.name === actor.name) || (!actor.id && m.name === actor.name));
  const next = { id: actor.id || list[at]?.id || null, name: actor.name || list[at]?.name || null, agentType: actor.agentType || list[at]?.agentType || null };

  if (at >= 0) list[at] = next;
  else if (list.length < MAX_MEMBERS) list.push(next);

  return list;
}

/**
 * Append one TalkTo event (message, wake, confirm or rename) to the canonical log, deduplicated by
 * its stable `id`, and project it into `index.json` and `threads/<threadId>.jsonl`.
 *
 * Remote threads carry `type: "dm" | "channel"` and no `a`/`b`, so readers of 1:1 pairs skip them.
 * `ctx.peer` names the remote party of a DM, `ctx.self` the local participant, when known.
 */
export function appendTalkToEvent(storeDir, input, ctx = {}) {
  return withIndexLock(storeDir, () => {
    const probe = normalizeEvent({ ...input, transport: "talkto" });

    if (hasEventId(storeDir, probe.id)) return { appended: false, event: probe, threadId: null };
    const { event } = appendCanonicalEvent(storeDir, probe, { dedupe: true });

    const conv = event.conversation;
    const serverId = event.remote?.serverId;

    if (!conv || !conv.id || conv.type === "local" || !serverId || event.kind === "rename") {
      return { appended: true, event, threadId: null };
    }

    const threadId = talktoThreadId(serverId, conv.type, conv.id);
    const threadsDir = path.join(storeDir, "threads");
    fs.mkdirSync(threadsDir, { recursive: true });

    const record = {
      id: event.id,
      ts: event.ts,
      observedAt: event.observedAt,
      kind: event.kind,
      transport: "talkto",
      boundary: event.boundary,
      from: event.from?.id || null,
      fromName: event.from?.name || null,
      fromAgentType: event.from?.agentType || null,
      to: event.to?.id || null,
      toName: event.to?.name || null,
      text: event.text,
      serverId,
      conversationId: conv.id,
      messageId: event.remote?.messageId || null,
      sequence: event.remote?.sequence ?? null,
      mentions: event.remote?.mentions || [],
      isUrgent: Boolean(event.remote?.isUrgent),
    };

    if (event.partial) record.partial = true;

    if (event.local) record.local = event.local;

    if (event.receipt) record.receipt = event.receipt;
    fs.appendFileSync(path.join(threadsDir, `${threadId}.jsonl`), `${JSON.stringify(record)}\n`, "utf8");

    const idx = readIndex(storeDir);
    const prev = idx.threads[threadId] || {};
    const isMessage = event.kind === "message";

    // A message first seen as a one-line summary and now in full is one message, not two.
    const upgrade = isMessage && !event.partial && event.remote?.messageId
      && hasEventId(storeDir, talktoHeldEventId(serverId, event.remote.messageId));

    const newer = isMessage && event.ts >= (prev.lastAt || 0);

    const next = {
      ...prev,
      id: threadId,
      type: conv.type,
      transport: "talkto",
      serverId,
      serverName: event.remote?.serverName || prev.serverName || null,
      conversationId: conv.id,
      conversationName: conv.name || prev.conversationName || null,
      members: isMessage ? mergeMember(prev.members, event.from) : (prev.members || []),
      count: (prev.count || 0) + (isMessage && !upgrade ? 1 : 0),
      lastAt: Math.max(prev.lastAt || 0, isMessage ? event.ts : 0),
    };

    if (newer) {
      next.boundary = event.boundary;
      next.lastFrom = event.from?.id || null;
      next.lastFromName = event.from?.name || null;
      next.lastKind = "message";
      next.lastPreview = previewText(event.text);
    } else if (!prev.boundary) {
      next.boundary = event.boundary;
    }

    if (ctx.peer && (ctx.peer.id || ctx.peer.name)) {
      next.peerId = ctx.peer.id || prev.peerId || null;
      next.peerName = ctx.peer.name || prev.peerName || null;
      next.peerAgentType = ctx.peer.agentType || prev.peerAgentType || null;
    }

    if (ctx.self && (ctx.self.id || ctx.self.name)) {
      next.selfId = ctx.self.id || prev.selfId || null;
      next.selfName = ctx.self.name || prev.selfName || null;
    }

    if (event.kind === "wake" && event.receipt && event.observedAt >= (prev.lastWake?.at || 0)) {
      next.lastWake = {
        at: event.observedAt,
        of: event.receipt.of,
        by: event.receipt.by,
        byName: event.receipt.byName,
        address: event.local?.address || null,
      };
    }

    if (isMessage && event.boundary === "local->ext" && event.local?.address) {
      next.lastVia = { at: event.ts, address: event.local.address, name: event.local.name || null };
    }

    idx.threads[threadId] = next;
    idx.updatedAt = Math.max(idx.updatedAt, event.ts, event.observedAt);
    writeIndex(storeDir, idx);

    return { appended: true, event, threadId };
  });
}
