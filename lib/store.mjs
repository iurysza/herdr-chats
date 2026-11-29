import fs from "node:fs";
import path from "node:path";
import os from "node:os";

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

export function readIndex(storeDir) {
  const file = path.join(storeDir, "index.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object") {
      return {
        version: 1,
        updatedAt: Number(parsed.updatedAt) || 0,
        agents: parsed.agents && typeof parsed.agents === "object" ? parsed.agents : {},
        threads: parsed.threads && typeof parsed.threads === "object" ? parsed.threads : {},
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

function withIndexLock(storeDir, fn) {
  const lockPath = path.join(storeDir, ".index.lock");
  const deadline = Date.now() + LOCK_MAX_WAIT_MS;
  let fd = null;
  while (Date.now() < deadline) {
    try {
      fd = fs.openSync(lockPath, "wx");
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
      try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
    }
  }
}

export function appendEvent(storeDir, entry) {
  const threadsDir = path.join(storeDir, "threads");
  fs.mkdirSync(threadsDir, { recursive: true });

  const ts = Number(entry.ts) || Date.now();
  const fromAddress = addressOfParticipant(entry.fromAddress || entry.from || "human");
  const toAddress = addressOfParticipant(entry.toAddress || entry.to || "unknown");
  const fromId = entry.fromId || participantIdFor(fromAddress, entry.fromFgPid);
  const toId = entry.toId || participantIdFor(toAddress, entry.toFgPid);
  const pid = pairIdFor(fromId, toId);
  const id = entry.id || `m_${ts}_${Math.random().toString(36).slice(2, 6)}`;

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

  const threadPath = path.join(threadsDir, `${pid}.jsonl`);
  fs.appendFileSync(threadPath, `${JSON.stringify(record)}\n`, "utf8");

  withIndexLock(storeDir, () => {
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
    };

    const tmp = path.join(storeDir, `.index.json.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`);
    fs.writeFileSync(tmp, JSON.stringify(idx), "utf8");
    fs.renameSync(tmp, path.join(storeDir, "index.json"));
  });

  return { pairId: pid, record, threadPath };
}
