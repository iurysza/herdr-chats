// Message presentation helpers: structured status parsing, burst grouping, clipping,
// typography blocks, relative time, memoized views, fingerprints, and header metadata.

import { dayBounds, formatClock, formatDayFast } from "./model-core.js";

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

/** Header view-model for any open thread. `peers` is opened beside its agent, so it names only the other side. */
export function threadHeaderMeta({ mode, row = null, me = null, peer = null, jump = null, live = null }) {
  if (mode === "remote" && row) return { title: row.title, jumpAddress: jump?.live ? jump.address : null, canPeek: false };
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

  // Only expose jump/peek when the target peer terminal is actually live right now (never for closed workers or bots).
  const jumpAddress = peerLiveNow ? activePeer.peerAddress : null;
  const pair = mode === "local" && !external && activeMe?.name;

  return {
    title: !activePeer ? (row?.title || "Chat") : pair ? `${activeMe.name} ↔ ${activePeer.peerName}` : activePeer.peerName,
    jumpAddress,
    canPeek: peerLiveNow,
  };
}
