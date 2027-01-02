// Herdr Chats: fast, read-only viewer for agent conversations, in herdr-t3's right panel.
// Two scopes: "This agent" (the focused agent's 1:1 hc threads) and "My Computer" (everything
// that crossed or stayed inside this Mac: TalkTo channels and DMs, bot threads, live local pairs).
// Reads ~/.local/state/herdr-chats/ (written by the hc PATH shim and the passive TalkTo logger).
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Popup, ScrollHandle } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  hc,
  home,
  nextCommand,
  props,
  readTextFile,
  run,
  setShared,
  settings,
  shared,
  spaces,
  terminals,
  theme,
  watchFolder,
  window as appWindow,
} from "herdr";
import { askPanelFocus, slotInFront, watchPanelFocus } from "./panel-focus.js";
import { beginStops, focusStop, onStop, reclaimStops, stop, stopsEnd, stopsInit, topUpStops, withFocusRing } from "./focus.js";
import { uiSurface } from "./ui-surface.js";
import * as U from "./unified.js";
import {
  DEFAULT_MSG_WINDOW,
  JUMP_KEY,
  SCOPE_COMPUTER,
  SCOPE_TERMINAL,
  SEEN_KEY,
  addressOfParticipant,
  annotateMessageBursts,
  botIconFor,
  chordHeld,
  cleanPreviewMemo,
  computerSections,
  dayBounds,
  defaultPeerLanding,
  defaultScope,
  flattenPeerSections,
  flattenSections,
  formatBytes,
  formatClock,
  formatRelativeTime,
  formatSlugLabel,
  harnessGlyph,
  isRemoteThread,
  isRemoteThreadId,
  liveFingerprint,
  localRows,
  messageView,
  nextFilter,
  nextLargeThreadEntry,
  nextThreadEntry,
  utf8ByteLength,
  normalizeProgram,
  otherScope,
  parseIndex,
  partitionPeers,
  peerSections,
  peersForAgent,
  projectIdentity,
  probePidFromHcInfo,
  programDisplayLabel,
  remoteRow,
  seenFingerprint,
  threadHeaderMeta,
  threadElements,
  threadJumpAddress,
  windowMessages,
} from "./model.js";
import { blank } from "./ui/parts.js";
import { button } from "./ui/button.js";
import { BADGE, RADIUS, ROW, TEXT } from "./ui/tokens.js";

const MOD = "mods/chats";
const STORE_REL = ".local/state/herdr-chats";
const IMAGE_CACHE = "cache/chats";
const MAX_CACHED_THREADS = 30;
const MAX_CACHED_IMAGES = 64;
const READ_LIMIT = 1024 * 1024; // readTextFile's cap
const sh = (script, args = []) => exec("sh", ["-c", script, "sh", ...args]);

function alpha(hex, a) {
  if (typeof hex !== "string") return "#ffffff18";
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim());
  if (!m) return hex;
  const full = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  const own = full.length === 8 ? parseInt(full.slice(6), 16) : 255;
  const share = parseInt(a, 16);
  if (!Number.isFinite(share)) return hex;
  return `#${full.slice(0, 6)}${Math.round((own * share) / 255).toString(16).padStart(2, "0")}`;
}

const withMono = (font, el) => el.font_family(font);

function keycap(label, t, font) {
  return div()
    .min_w(BADGE.sm.h)
    .h(BADGE.sm.h)
    .px(BADGE.sm.px)
    .flex()
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(RADIUS.sm)
    .bg(t.surface)
    .border_1()
    .border_color(alpha(t.foreground, "14"))
    .font_family(font)
    .text_size(BADGE.sm.text)
    .font_medium()
    .text_color(t.muted)
    .child(label);
}

function programBadge(t, font, programKey, programObj, size = 18, radius = RADIUS.sm) {
  if (programObj?.icon) {
    const iconSize = size >= 24 ? size - 8 : size >= 20 ? size - 6 : size - 2;
    const icon = programObj.tint
      ? svg(programObj.icon).size(iconSize).text_color(t.muted)
      : image(programObj.icon).size(iconSize);
    return h_flex()
      .size(size)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(radius)
      .bg(alpha(t.foreground, "0c"))
      .border_1()
      .border_color(alpha(t.foreground, "14"))
      .child(icon);
  }
  const botIcon = botIconFor(programKey, MOD);
  if (botIcon) {
    return h_flex()
      .size(size)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(radius)
      .overflow_hidden()
      .border_1()
      .border_color(alpha(t.foreground, "16"))
      .child(image(botIcon).size(size));
  }
  const g = harnessGlyph(programKey);
  const toneColor = t[g.tone] ?? t.muted;
  const textSize = size <= 20 ? TEXT.micro : size <= 24 ? TEXT.label : TEXT.body;
  return h_flex()
    .size(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(radius)
    .bg(alpha(toneColor, "1f"))
    .border_1()
    .border_color(alpha(toneColor, "33"))
    .child(withMono(font, div().text_size(textSize).font_semibold().text_color(toneColor).child(g.text)));
}

/** What unified.js needs from this file to draw in the same visual language. */
const KIT = { MOD, alpha, withMono, keycap, programBadge, stop, withFocusRing };

function isSyntheticPutMessage(m, atts) {
  if (!atts.length) return false;
  if (m.kind === "put") return true;
  if (atts.length === 1 && atts[0]?.name && typeof m.text === "string" && m.text.trim() === `Sent file ${atts[0].name}`) {
    return true;
  }
  return false;
}

function extractSessionLabel(labels) {
  if (!labels || typeof labels !== "object") return null;
  for (const k of ["pi.session.file", "pi.session", "agy.session", "antigravity.session", "claude.session", "codex.session"]) {
    if (typeof labels[k] === "string" && labels[k].trim()) return labels[k].trim();
  }
  return null;
}

function liveTerminalMap(fgPids) {
  const map = new Map();
  for (const term of terminals() ?? []) {
    if (!term?.address) continue;
    const probedPid = fgPids?.has(term.address) ? fgPids.get(term.address) : undefined;
    const isShell = Boolean(term.program?.shell) || probedPid === 0;
    const isAgent = !isShell && Boolean(term.status || term.program?.agent);
    const labels = term.labels && typeof term.labels === "object" ? term.labels : null;
    const projTitle =
      (typeof labels?.["proj.title"] === "string" && labels["proj.title"].trim()) ||
      (typeof labels?.["project.title"] === "string" && labels["project.title"].trim()) ||
      null;
    const isSubagent = Boolean(term.parent || labels?.parent || labels?.["project.role"] === "worker");
    const rawName = typeof term.name === "string" ? term.name.trim() : null;
    const subName = isSubagent && rawName && !/^\d+$/.test(rawName) && rawName !== term.address
      ? formatSlugLabel(rawName)
      : null;
    map.set(term.address, {
      address: term.address,
      name: projTitle || subName || term.name || term.title || term.address,
      title: projTitle || subName || term.title || term.name || term.address,
      projTitle,
      isSubagent,
      rawName,
      labels,
      ...projectIdentity(term),
      status: term.status || null,
      isShell,
      isAgent,
      turn: Number.isFinite(Number(term.turn)) ? Number(term.turn) : null,
      sessionId: extractSessionLabel(labels),
      fgPid: probedPid && probedPid > 0 ? probedPid : null,
      programKey: term.report?.app || term.program?.key || null,
      program: term.program || null,
    });
  }
  for (const a of agents() ?? []) {
    if (!a?.address) continue;
    const prev = map.get(a.address) || {};
    const probedPid = fgPids?.has(a.address) ? fgPids.get(a.address) : undefined;
    const isShell = Boolean(a.program?.shell) || probedPid === 0;
    const preferred = prev.projTitle || (prev.isSubagent && prev.rawName && !/^\d+$/.test(prev.rawName) ? formatSlugLabel(prev.rawName) : null);
    map.set(a.address, {
      ...prev,
      address: a.address,
      name: preferred || a.pane_name || a.tab_name || prev.name || a.address,
      title: preferred || a.pane_name || a.tab_name || a.title || prev.title || a.address,
      status: a.status || prev.status || "idle",
      isShell,
      isAgent: !isShell,
      fgPid: probedPid && probedPid > 0 ? probedPid : (prev.fgPid ?? null),
      programKey: a.app || a.program?.key || prev.programKey || null,
      program: a.program || prev.program || null,
    });
  }
  return map;
}

export default class Chats extends View {
  init(p, cx) {
    this.closed = false;
    this.storeDir = `${home()}/${STORE_REL}`;
    this.lastAgent = null;
    this.lastPane = null;
    this.lastJumpN = 0;
    this.jumpPeerAddress = null;
    this.selectedThreadId = null;
    this.showAll = null; // null = automatic landing (list unless single active peer)
    this.foldedPeers = new Set(["closed"]); // ids of the folded This agent sections
    this.peerCursorId = null;
    this.peerRowIndex = new Map();
    this.msgWindow = DEFAULT_MSG_WINDOW;
    this.hot = null;

    this.index = parseIndex(null);
    this.lastRawIdx = null;
    this.fgPids = new Map(); // address -> live foreground agent pid (or null when shell)
    this.fgPidCheckedAt = new Map();
    this.probingPids = new Set();
    this.threadCache = new Map(); // LRU: threadId -> parsed entry (see nextThreadEntry), appended to in place
    this.staleThreads = new Set(); // cached threads whose file changed since they were read
    this.refreshing = new Map(); // threadId -> rerun requested (singleflight)
    this.messages = [];
    this.loadedThreadId = null;
    this.loadingThreadId = null;
    this.reloadingIdx = false;
    this.reloadAgain = null; // a reload asked for while one runs: null, or { force }
    this.pending = null; // store changes seen while hidden: { index, threads: Set }
    this.memo = new Map(); // derived view data, keyed by what it was computed from
    this.indexGen = 0;
    this.timers = [];

    this.folderWatch = null;
    this.cachedImages = new Map(); // Cross-thread LRU: absPath -> relPath
    this.failedImages = new Set();
    this.inFlightImages = new Set();
    this.cacheId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.cacheSerial = 0;
    this.listFocus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    stopsInit(this, cx, { keyboard: Boolean(p?.overlay) });
    this.lastPanelFocused = null;
    this.stopScrollIndex = new Map();

    // Unified view. `scope` stays null (automatic) until the person picks one.
    this.scope = null;
    this.filter = "all";
    this.localOpen = false;
    this.cursorId = null; // row under the keyboard cursor in the My Computer list
    this.openId = null; // thread open from the My Computer list
    this.selMsgId = null; // selected message in a thread (null: newest for inspector)
    this.inspecting = false;
    this.expandedMsgs = new Set();
    this.pendingScrollEnd = false;
    this.listScroll = ScrollHandle.new();
    this.listRowIndex = new Map();
    this.msgRowIndex = new Map();
    this.visibleMsgIds = [];
    this.visibleMsgExpandKeys = new Map();
    this.asyncCx = null;

    if (checking()) return;
    // Overlay: take the keyboard on mount. Panel: watch for ⌘2 / ⌃Tab requests from init, since a hidden copy isn't redrawn.
    if (p?.overlay) cx.timer.after(0, () => this.listFocus.focus());
    else this.timers.push(watchPanelFocus(this, "chats", cx, () => this.listFocus));

    cx.spawn(async (acx) => {
      this.asyncCx = acx;
      await this.reloadIndex(acx, true);
    });
    const ui = uiSurface({ mod: "chats", read: () => this.uiRead() });
    cx.spawn(async (acx) => {
      this.asyncCx = acx;
      while (!this.closed) {
        const c = await nextCommand();
        if (this.closed) return;
        if (ui(c, acx)) continue;
        this.onCommand(c, acx);
      }
    });

    // Live updates filtered to relevant files (ignores temp files and unrelated threads).
    cx.spawn(async (acx) => {
      this.asyncCx = acx;
      for (;;) {
        if (this.closed) return;
        try {
          this.folderWatch = watchFolder(this.storeDir);
          const changed = await this.folderWatch;
          this.folderWatch = null;
          if (this.closed) return;
          if (!Array.isArray(changed) || changed.length === 0) continue;

          let needIndex = false;
          const threads = new Set();
          for (const p of changed) {
            if (p === this.storeDir || p.endsWith("/index.json")) {
              needIndex = true;
            } else if (p.includes("/threads/") && p.endsWith(".jsonl")) {
              const m = /\/threads\/([^/]+)\.jsonl$/.exec(p);
              if (m) threads.add(m[1]);
            }
          }
          // Mark changed background threads stale rather than dropping them: the next read parses only the appended lines.
          for (const id of threads) if (this.threadCache.has(id)) this.staleThreads.add(id);
          if (!needIndex && !threads.size) continue;
          if (!this.isShowing()) {
            // Hidden: remember what changed and read it once, when the panel is shown again.
            const pend = this.pending || (this.pending = { index: false, threads: new Set() });
            pend.index = pend.index || needIndex;
            for (const id of threads) pend.threads.add(id);
            continue;
          }
          await this.applyChanges(acx, needIndex, threads);
        } catch {
          await acx.sleep(3000);
        }
      }
    });

    // Catch up once the panel is shown again after changes arrived while it was hidden. Hidden copies
    // aren't redrawn, so render alone can't be relied on. A no-op tick while nothing is pending.
    this.timers.push(cx.timer.every(1000, (tcx) => {
      if (this.pending && this.isShowing()) tcx.spawn((acx) => this.flushPending(acx));
    }));
    // Slow visibility-gated safety fallback (30s) in case the folder was created after mount.
    this.timers.push(cx.timer.every(30_000, (tcx) => {
      if (!this.isShowing()) return;
      tcx.spawn((acx) => this.reloadIndex(acx, false));
    }));
  }

  /** Visible to the person: the window is up and this copy is the overlay or the panel page in front. */
  isShowing() {
    return appWindow()?.visible !== false && this.isPanelVisible();
  }

  async applyChanges(acx, needIndex, threads) {
    const activeChanged = Boolean(this.selectedThreadId && threads.has(this.selectedThreadId));
    if (needIndex) await this.reloadIndex(acx, activeChanged);
    else if (activeChanged) await this.refreshThreadFromDisk(this.selectedThreadId, acx);
  }

  async flushPending(acx) {
    const pend = this.pending;
    if (!pend || this.closed) return;
    this.pending = null;
    await this.applyChanges(acx, pend.index, pend.threads);
  }

  async close() {
    this.closed = true;
    for (const t of this.timers) { try { t?.cancel(); } catch { /* ignore */ } }
    this.timers = [];
    try { this.folderWatch?.cancel(); } catch { /* ignore */ }
    stopsEnd(this);
    try { this.listFocus?.release(); } catch { /* ignore */ }
    try { this.scroll?.release(); } catch { /* ignore */ }
    try { this.listScroll?.release(); } catch { /* ignore */ }
    if (!checking()) {
      await sh('for f in "$1"/"$2"-*; do [ ! -f "$f" ] || rm -f "$f"; done', [`${appHome()}/${IMAGE_CACHE}`, this.cacheId]).catch(() => {});
    }
  }

  isPanelVisible() {
    return Boolean(props()?.overlay) || slotInFront("chats");
  }

  putThreadCache(threadId, entry) {
    if (this.threadCache.has(threadId)) this.threadCache.delete(threadId);
    this.threadCache.set(threadId, entry);
    if (this.threadCache.size > MAX_CACHED_THREADS) {
      const oldest = this.threadCache.keys().next().value;
      if (oldest) this.threadCache.delete(oldest);
    }
  }

  runAsync(cx, fn) {
    if (this.closed) return;
    if (typeof cx?.spawn === "function") {
      cx.spawn((acx) => fn(acx));
    } else {
      void fn(cx || this.asyncCx);
    }
  }

  notifyAsync(cx) {
    if (this.closed) return;
    try {
      if (cx && typeof cx.spawn !== "function" && typeof cx.notify === "function") {
        cx.notify();
        return;
      }
    } catch { /* fall through to persistent asyncCx */ }
    try {
      this.asyncCx?.notify();
    } catch { /* ignore */ }
  }

  /** `compute()` once per distinct `key` (a string): render and key handlers ask for the same derived data many times. */
  memoize(name, key, compute) {
    const hit = this.memo.get(name);
    if (hit && hit.key === key) return hit.value;
    const value = compute();
    this.memo.set(name, { key, value });
    return value;
  }

  /** The live terminal map, kept as the same object while nothing in it changed, plus its fingerprint. */
  liveSnapshot() {
    const live = liveTerminalMap(this.fgPids);
    const key = liveFingerprint(live);
    return this.memoize("live", key, () => ({ live, key }));
  }

  seenSnapshot() {
    const seen = shared(SEEN_KEY) ?? {};
    const key = seenFingerprint(seen);
    return this.memoize("seen", key, () => ({ seen, key }));
  }

  /** The focused agent's 1:1 peers, recomputed only when the index, live terminals or seen map change. */
  currentPeers(snap = null) {
    if (!this.lastAgent) return [];
    const { live, key: liveKey } = snap?.live ?? this.liveSnapshot();
    const { seen, key: seenKey } = snap?.seen ?? this.seenSnapshot();
    return this.memoize("peers", `${this.indexGen}|${this.lastAgent}|${liveKey}|${seenKey}`, () =>
      peersForAgent(this.index, this.lastAgent, live, seen));
  }

  /** All live local pairs (unfiltered), for the thread open from the My Computer list. */
  currentLocalRows(snap = null) {
    const { live, key: liveKey } = snap?.live ?? this.liveSnapshot();
    const { seen, key: seenKey } = snap?.seen ?? this.seenSnapshot();
    const minute = Math.floor(Date.now() / 60_000);
    return this.memoize("localRows", `${this.indexGen}|${this.lastAgent}|${liveKey}|${seenKey}|${minute}`, () =>
      localRows(this.index, live, seen, { focusAddress: this.lastAgent }));
  }

  /**
   * The messages on screen (the newest `limit`) with their day and burst marks, cached per messages
   * array, window and day so redraws that change neither (hover, selection, expand) skip the work.
   */
  annotatedWindow(messages, limit) {
    const todayStart = dayBounds(Date.now()).todayStart;
    const c = this.annotatedCache;
    if (c && c.messages === messages && c.limit === limit && c.todayStart === todayStart) return c.value;
    const { visible, hiddenCount } = windowMessages(messages, limit);
    const value = { visible, hiddenCount, annotated: annotateMessageBursts(visible, dayBounds(Date.now())) };
    this.annotatedCache = { messages, limit, todayStart, value };
    return value;
  }

  /** True when any of `messages` (the drawn window) can be expanded. Cached per array. */
  anyExpandable(messages) {
    if (this.expandableFor?.messages === messages) return this.expandableFor.value;
    const value = messages.some((m) => Boolean(m.text) && messageView(m).clip.truncated);
    this.expandableFor = { messages, value };
    return value;
  }

  /** The My Computer sections, recomputed only when their inputs change (and once a minute for bot recency). */
  currentSections(snap = null) {
    const { live, key: liveKey } = snap?.live ?? this.liveSnapshot();
    const { seen, key: seenKey } = snap?.seen ?? this.seenSnapshot();
    const minute = Math.floor(Date.now() / 60_000);
    return this.memoize("sections", `${this.indexGen}|${this.filter}|${this.lastAgent}|${liveKey}|${seenKey}|${minute}`, () =>
      computerSections(this.index, live, seen, { filter: this.filter, focusAddress: this.lastAgent }));
  }

  openInFiles(absPath) {
    if (!absPath) return;
    if (props()?.overlay) closeOverlay(props().overlay);
    run("layout.select", { stack: "panel-body", child: "files" });
    run("layout.show", { id: "panel" });
    run(`t3-files.open:${absPath}`, {});
    if (!props()?.overlay) askPanelFocus("files");
  }

  /**
   * Non-blocking cross-thread LRU image cache: never deletes another peer's cached
   * images on switch (only evicts beyond MAX_CACHED_IMAGES) and never delays text paint.
   * Always notifies through a live AsyncContext so cached previews paint immediately.
   */
  queueImageCache(messages, cx) {
    if (this.closed || checking()) return;
    const todo = [];
    for (const m of messages) {
      for (const att of m.attachments || []) {
        if (!att?.isImage || !att.path) continue;
        if (this.cachedImages.has(att.path)) {
          // Bump LRU recency.
          const rel = this.cachedImages.get(att.path);
          this.cachedImages.delete(att.path);
          this.cachedImages.set(att.path, rel);
          continue;
        }
        if (this.failedImages.has(att.path) || this.inFlightImages.has(att.path)) continue;
        this.inFlightImages.add(att.path);
        todo.push([att.path, att.name || "image.png"]);
        if (todo.length >= 24) break;
      }
      if (todo.length >= 24) break;
    }
    if (!todo.length) return;

    const dir = `${appHome()}/${IMAGE_CACHE}`;
    const args = todo.flatMap(([src, name]) => [
      src,
      `${this.cacheId}-${++this.cacheSerial}-${String(name).replace(/[^\w.-]/g, "_").slice(-80)}`,
    ]);

    this.runAsync(cx, async (acx) => {
      try {
        const out = await sh(
          `mkdir -p "$1" || exit; d=$1; shift
          while [ "$#" -ge 2 ]; do
            if [ -f "$1" ] && { ln -f "$1" "$d/$2" 2>/dev/null || cp -f "$1" "$d/$2"; }; then printf '%s\\n' "$2"; fi
            shift 2
          done`,
          [dir, ...args],
        );
        if (this.closed) return;
        const copied = new Set(String(out?.stdout || "").split("\n").filter(Boolean));
        let changed = false;
        for (let i = 0; i < args.length; i += 2) {
          const src = args[i];
          const fname = args[i + 1];
          this.inFlightImages.delete(src);
          if (copied.has(fname)) {
            this.cachedImages.set(src, `${IMAGE_CACHE}/${fname}`);
            changed = true;
          } else {
            this.failedImages.add(src);
            changed = true;
          }
        }
        // Evict oldest images past LRU cap.
        const evict = [];
        while (this.cachedImages.size > MAX_CACHED_IMAGES) {
          const oldest = this.cachedImages.entries().next().value;
          if (!oldest) break;
          this.cachedImages.delete(oldest[0]);
          evict.push(`${appHome()}/${oldest[1]}`);
        }
        if (evict.length) exec("rm", ["-f", ...evict]).catch(() => {});
        if (changed) this.notifyAsync(acx);
      } catch {
        for (let i = 0; i < args.length; i += 2) {
          this.inFlightImages.delete(args[i]);
          this.failedImages.add(args[i]);
        }
        this.notifyAsync(acx);
      }
    });
  }

  /**
   * The next cached entry for a thread file, parsing only what was appended since `prev`. Files over
   * `readTextFile`'s 1 MiB limit keep the newest 200 lines, then follow appends by byte offset.
   * Returns `prev` itself when nothing changed.
   */
  async readThreadEntry(threadId, prev, remote) {
    const file = `${this.storeDir}/threads/${threadId}.jsonl`;
    const opts = { remote, homeDir: home() };
    if (!prev?.large) {
      let raw;
      try {
        raw = await readTextFile(file);
      } catch {
        raw = undefined; // over 1 MiB
      }
      // A file at the 1 MiB read limit may come back cut short: follow it by byte offset instead.
      if (raw !== undefined && !(typeof raw === "string" && raw.length >= READ_LIMIT / 4 && utf8ByteLength(raw) >= READ_LIMIT)) {
        return nextThreadEntry(prev, raw, opts);
      }
      prev = null;
    }
    try {
      if (prev?.large) {
        // One snapshot: the size, then the bytes from just before the offset (a line end) up to it.
        const off = prev.byteOffset;
        const res = await sh(
          's=$(wc -c < "$1") || exit 1; echo $s; if [ "$s" -gt "$2" ]; then tail -c +"$2" "$1" | head -c $((s - $2 + 1)); fi',
          [file, String(off)],
        );
        if (res.code === 0) {
          const nl = res.stdout.indexOf("\n");
          const size = Number(res.stdout.slice(0, nl));
          const body = res.stdout.slice(nl + 1);
          if (size === off) return prev;
          // Still the same file when the byte before the offset ends a line; else it was rotated.
          if (size > off && (body[0] === "\n" || body[0] === "}")) return nextLargeThreadEntry(prev, body.slice(1), size, opts);
        }
      }
      const res = await sh('s=$(wc -c < "$1") || exit 1; echo $s; head -c "$s" "$1" | tail -n 200', [file]);
      if (res.code !== 0) return prev;
      const nl = res.stdout.indexOf("\n");
      return nextLargeThreadEntry(null, res.stdout.slice(nl + 1), Number(res.stdout.slice(0, nl)) || 0, opts);
    } catch {
      return prev;
    }
  }

  /** Probe live foreground agent PID via `hc get --json` (cached 4s) to catch same-harness restarts. */
  probeFgPid(address, cx, force = false) {
    if (!address || address === "human" || this.closed || checking()) return;
    const lastAt = this.fgPidCheckedAt.get(address) || 0;
    if (!force && Date.now() - lastAt < 4000) return;
    if (this.probingPids.has(address)) return;
    this.probingPids.add(address);
    this.runAsync(cx, async (acx) => {
      try {
        const res = await hc(["get", "--json", address]);
        this.probingPids.delete(address);
        if (this.closed) return;
        this.fgPidCheckedAt.set(address, Date.now());
        let nextPid = null;
        if (res?.code === 0 && res.stdout) {
          try {
            nextPid = probePidFromHcInfo(JSON.parse(res.stdout));
          } catch { /* ignore */ }
        }
        const prev = this.fgPids.has(address) ? this.fgPids.get(address) : undefined;
        this.fgPids.set(address, nextPid);
        if (prev !== nextPid) this.notifyAsync(acx);
      } catch {
        this.probingPids.delete(address);
      }
    });
  }

  /** A jump asked for and not yet followed, or null. */
  waitingJump() {
    const jump = shared(JUMP_KEY);
    return jump && Number(jump.n) > this.lastJumpN && Date.now() - Number(jump.at || 0) < 10_000 ? jump : null;
  }

  applyFocusAndJump() {
    const jump = this.waitingJump();
    if (jump) {
      this.lastJumpN = Number(jump.n);
      if (jump.agent) this.lastAgent = jump.agent;
      if (jump.threadId) {
        this.selectedThreadId = jump.threadId;
        this.jumpPeerAddress = jump.peer || null;
        this.showAll = false;
        this.msgWindow = DEFAULT_MSG_WINDOW;
        this.inspecting = false;
        this.selMsgId = null;
        // A remote thread only exists machine-wide; a local one opens beside its terminal as before.
        const remote = isRemoteThread(this.index?.threads?.[jump.threadId]) || isRemoteThreadId(jump.threadId);
        this.scope = remote ? SCOPE_COMPUTER : null;
        this.openId = remote ? jump.threadId : null;
        if (remote) { this.cursorId = jump.threadId; this.pendingScrollEnd = true; }
      }
      return true;
    }
    const f = focused();
    if (f?.terminal) {
      const changed = this.lastAgent !== f.terminal;
      this.lastAgent = f.terminal;
      this.lastPane = f.pane;
      if (changed) {
        this.jumpPeerAddress = null;
        this.selectedThreadId = null;
        this.showAll = null;
        this.foldedPeers.add("closed");
        this.peerCursorId = null;
        this.inspecting = false;
        this.selMsgId = null;
        this.expandedMsgs.clear();
        this.msgWindow = DEFAULT_MSG_WINDOW;
      }
      return changed;
    }
    return false;
  }

  markSeen(threadId, lastAt) {
    if (!threadId || !lastAt || !this.isPanelVisible()) return;
    const prev = shared(SEEN_KEY);
    const map = prev && typeof prev === "object" ? { ...prev } : {};
    if ((Number(map[threadId]) || 0) >= lastAt) return;
    map[threadId] = lastAt;
    setShared(SEEN_KEY, map);
  }

  /**
   * Singleflight: a reload asked for while one runs is not dropped (that lost index writes landing
   * mid-read); it runs once more after, with any thread refresh it asked for.
   */
  async reloadIndex(cx, forceThreadRefresh = false) {
    if (this.closed) return;
    if (this.reloadingIdx) {
      this.reloadAgain = { force: Boolean(this.reloadAgain?.force || forceThreadRefresh) };
      return;
    }
    this.reloadingIdx = true;
    try {
      let force = forceThreadRefresh;
      for (;;) {
        await this.reloadIndexOnce(cx, force);
        if (!this.reloadAgain || this.closed) break;
        force = this.reloadAgain.force;
        this.reloadAgain = null;
      }
    } finally {
      this.reloadingIdx = false;
    }
  }

  async reloadIndexOnce(cx, forceThreadRefresh) {
    this.applyFocusAndJump();
    let rawIdx = null;
    try {
      rawIdx = await readTextFile(`${this.storeDir}/index.json`);
    } catch {
      rawIdx = null;
    }
    if (this.closed) return;

    const idxChanged = rawIdx !== this.lastRawIdx;
    if (idxChanged) {
      this.lastRawIdx = rawIdx;
      this.index = parseIndex(rawIdx);
      this.indexGen++;
    }

    const peers = this.currentPeers();

    if (this.scopeFor(peers.length) === SCOPE_COMPUTER) {
      if (this.openId) {
        const switched = this.openId !== this.loadedThreadId;
        this.selectedThreadId = this.openId;
        if (idxChanged || switched || forceThreadRefresh) await this.refreshThreadFromDisk(this.openId, cx);
      }
      if (idxChanged) cx.notify();
      return;
    }

    if (peers.length === 0) {
      if (this.selectedThreadId !== null || this.messages.length > 0) {
        this.selectedThreadId = null;
        this.messages = [];
        this.loadedThreadId = null;
        cx.notify();
      }
      return;
    }

    const landing = defaultPeerLanding(peers);
    const showList = this.showAll !== null ? this.showAll : landing.showList;
    if (showList && !this.jumpPeerAddress) {
      if (idxChanged) cx.notify();
      return;
    }

    const hit =
      peers.find((p) => p.threadId === this.selectedThreadId) ||
      (this.jumpPeerAddress ? peers.find((p) => p.peerAddress === this.jumpPeerAddress) : null) ||
      (landing.threadId ? peers.find((p) => p.threadId === landing.threadId) : null);
    if (!hit) {
      if (idxChanged) cx.notify();
      return;
    }
    const switched = hit.threadId !== this.loadedThreadId;
    this.selectedThreadId = hit.threadId;
    this.jumpPeerAddress = null;

    if (idxChanged || switched || forceThreadRefresh) {
      await this.refreshThreadFromDisk(hit.threadId, cx);
    }
  }

  /** Instant switch from in-memory cache + non-blocking disk refresh. */
  selectThread(threadId, cx) {
    this.selectedThreadId = threadId;
    this.peerCursorId = threadId;
    this.showAll = false;
    this.msgWindow = DEFAULT_MSG_WINDOW;
    this.hot = null;
    this.selMsgId = null;
    this.inspecting = false;
    this.pendingScrollEnd = true;
    this.expandedMsgs.clear();

    const cached = this.threadCache.get(threadId);
    if (cached) {
      this.messages = cached.messages;
      this.loadedThreadId = threadId;
      this.queueImageCache(cached.messages, cx);
      const tInfo = this.index?.threads?.[threadId];
      if (tInfo?.lastAt) this.markSeen(threadId, tInfo.lastAt);
      if (this.kbFocus) this.listFocus.focus();
      cx.notify();
    } else {
      // Paint switched peer tab immediately while disk read runs.
      this.messages = [];
      this.loadedThreadId = threadId;
      if (this.kbFocus) this.listFocus.focus();
      cx.notify();
    }

    this.runAsync(cx, (acx) => this.refreshThreadFromDisk(threadId, acx));
  }

  /**
   * Bring a thread's cache up to date and show it if it is still the selected one. Singleflight per
   * thread: a call while a read of the same thread is running asks that read to go once more instead
   * of starting a second one, so a burst of appends costs at most two reads.
   */
  async refreshThreadFromDisk(threadId, cx) {
    if (!threadId || this.closed) return;
    if (this.refreshing.has(threadId)) {
      this.refreshing.set(threadId, true);
      return;
    }
    this.loadingThreadId = threadId;
    try {
      do {
        this.refreshing.set(threadId, false);
        this.staleThreads.delete(threadId);
        const remote = isRemoteThread(this.index?.threads?.[threadId]) || isRemoteThreadId(threadId);
        const prev = this.threadCache.get(threadId) || null;
        const next = await this.readThreadEntry(threadId, prev, remote);
        if (this.closed) return;
        if (next && next !== prev) this.putThreadCache(threadId, next);
        // Dropped on a thread switch: the read still warmed the cache, but it paints nothing.
        if (this.selectedThreadId !== threadId || !next) continue;
        const tInfo = this.index?.threads?.[threadId];
        if (tInfo?.lastAt) this.markSeen(threadId, tInfo.lastAt);
        if (this.loadedThreadId === threadId && this.messages === next.messages) continue;
        this.messages = next.messages;
        this.loadedThreadId = threadId;
        // Paint text immediately, then cache any uncached images asynchronously.
        this.notifyAsync(cx);
        this.queueImageCache(next.messages, cx);
      } while (this.refreshing.get(threadId) && !this.closed);
    } finally {
      this.refreshing.delete(threadId);
      if (this.loadingThreadId === threadId) this.loadingThreadId = null;
    }
  }

  /** The scope in effect: the person's pick, else This agent when the focused agent has peers. */
  scopeFor(peerCount) {
    return this.scope ?? defaultScope(Boolean(this.lastAgent), peerCount);
  }

  currentScope() {
    const peers = this.currentPeers();
    return this.scopeFor(peers.length);
  }

  setScope(scope, cx) {
    if (scope === this.currentScope() && this.scope !== null) return;
    this.scope = scope;
    this.openId = null;
    this.inspecting = false;
    this.selMsgId = null;
    this.showAll = null;
    this.foldedPeers.add("closed");
    this.selectedThreadId = null;
    this.hot = null;
    this.expandedMsgs.clear();
    if (this.kbFocus && this.onStop() !== `chats-scope-${scope}`) this.listFocus.focus();
    cx.notify();
    this.runAsync(cx, (acx) => this.reloadIndex(acx, false));
  }

  setFilter(filter, cx) {
    this.scope = SCOPE_COMPUTER;
    this.filter = filter;
    cx.notify();
  }

  focusStop(id, cx) {
    return focusStop(this, id, cx);
  }

  onStop() {
    return onStop(this);
  }

  toggleLocal(cx) {
    this.localOpen = !this.localOpen;
    if (!this.localOpen && this.kbFocus) {
      const cur = this.onStop?.();
      if (cur && cur.startsWith("chats-urow-")) {
        const threadId = cur.slice("chats-urow-".length);
        if (this.currentSections().local.some((r) => r.threadId === threadId)) {
          this.focusStop?.("chats-section-local", cx);
        }
      }
    }
    cx.notify();
  }

  togglePeerSection(id, cx) {
    const wasFolded = this.foldedPeers.delete(id);
    if (!wasFolded) {
      this.foldedPeers.add(id);
      if (this.kbFocus) {
        const cur = this.onStop?.();
        if (cur && cur.startsWith("chats-row-")) {
          const threadId = cur.slice("chats-row-".length);
          const sec = this.peerSections(this.currentPeers()).find((s) => s.id === id);
          if (sec?.peers?.some((p) => p.threadId === threadId)) {
            this.focusStop?.(`chats-section-${id}`, cx);
          }
        }
      }
    }
    cx.notify();
  }

  /** The This agent list's sections, folded or not. */
  peerSections(peers) {
    return peerSections(peers, this.liveSnapshot().live.get(this.lastAgent) || null);
  }

  /** The rows the cursor can reach, in the order they are drawn. */
  visiblePeers(peers) {
    return flattenPeerSections(this.peerSections(peers), this.foldedPeers);
  }

  movePeerCursor(delta, cx) {
    const peers = this.currentPeers();
    const flat = this.visiblePeers(peers);
    if (!flat.length) return;
    const at = flat.findIndex((p) => p.threadId === this.peerCursorId);
    const next = flat[Math.min(flat.length - 1, Math.max(0, (at < 0 ? 0 : at) + delta))];
    this.peerCursorId = next.threadId;
    const child = this.peerRowIndex.get(next.threadId);
    if (child !== undefined) this.scroll.scroll_to_item(child);
    this.focusStop?.(`chats-row-${next.threadId}`, cx);
    cx.notify();
  }

  toggleSelectedMessageExpand(cx) {
    const targetId = this.selMsgId || this.visibleMsgIds[this.visibleMsgIds.length - 1] || null;
    const key = targetId ? this.visibleMsgExpandKeys.get(targetId) : null;
    if (!key) return false;
    this.toggleExpandMessage(key, cx);
    return true;
  }

  /** The My Computer list as drawn now: sections, and the rows the cursor can reach. */
  computerRows() {
    const sections = this.currentSections();
    return { sections, flat: flattenSections(sections, this.localOpen) };
  }

  moveCursor(delta, cx) {
    const { flat } = this.computerRows();
    if (!flat.length) return;
    const at = flat.findIndex((r) => r.threadId === this.cursorId);
    const next = flat[Math.min(flat.length - 1, Math.max(0, (at < 0 ? 0 : at) + delta))];
    this.cursorId = next.threadId;
    const child = this.listRowIndex.get(next.threadId);
    if (child !== undefined) this.listScroll.scroll_to_item(child);
    this.focusStop?.(`chats-urow-${next.threadId}`, cx);
    cx.notify();
  }

  openThread(threadId, cx) {
    if (!threadId) return;
    this.scope = SCOPE_COMPUTER;
    this.openId = threadId;
    this.cursorId = threadId;
    this.inspecting = false;
    this.selMsgId = null;
    this.pendingScrollEnd = true;
    this.selectThread(threadId, cx);
  }

  closeThread(cx) {
    const returnId = this.openId || this.cursorId;
    this.openId = null;
    this.inspecting = false;
    this.selMsgId = null;
    this.selectedThreadId = null;
    this.hot = null;
    this.expandedMsgs.clear();
    if (this.kbFocus) {
      if (!returnId || !this.focusStop(`chats-urow-${returnId}`, cx)) this.listFocus.focus();
    }
    cx.notify();
  }

  backToPeerList(cx) {
    const returnId = this.selectedThreadId || this.peerCursorId;
    this.showAll = true;
    this.selectedThreadId = null;
    this.inspecting = false;
    this.selMsgId = null;
    this.expandedMsgs.clear();
    if (this.kbFocus) {
      if (!returnId || !this.focusStop(`chats-row-${returnId}`, cx)) this.listFocus.focus();
    }
    cx.notify();
  }

  selectMessage(id, cx) {
    this.selMsgId = this.selMsgId === id ? null : id;
    cx.notify();
  }

  toggleExpandMessage(key, cx) {
    if (!key) return;
    if (this.expandedMsgs.has(key)) this.expandedMsgs.delete(key);
    else this.expandedMsgs.add(key);
    cx.notify();
  }

  toggleInspector(cx) {
    if (this.messages.length === 0) return;
    this.inspecting = !this.inspecting;
    if (this.kbFocus) {
      const target = this.inspecting ? "chats-prov-close" : "chats-hdr-inspect";
      if (!this.focusStop(target, cx)) this.listFocus.focus();
    }
    cx.notify();
  }

  moveMessage(delta, cx) {
    const ids = this.visibleMsgIds;
    if (!ids.length) return;
    const at = this.selMsgId ? ids.indexOf(this.selMsgId) : ids.length - 1;
    const next = ids[Math.min(ids.length - 1, Math.max(0, (at < 0 ? ids.length - 1 : at) + delta))];
    this.selMsgId = next;
    const child = this.msgRowIndex.get(next);
    if (child !== undefined) this.scroll.scroll_to_item(child);
    this.focusStop?.(`chats-msg-${next}`, cx);
    cx.notify();
  }

  closeInspector(cx) {
    this.inspecting = false;
    if (this.kbFocus) {
      if (!this.focusStop("chats-hdr-inspect", cx)) this.listFocus.focus();
    }
    cx.notify();
  }

  jumpTo(address, cx) {
    if (!address) return;
    this.hot = null;
    run("agent.focus", { terminal: address });
    cx.notify();
  }

  /** What the state puts on screen: the scope, the list or the thread open in it. Changes nothing, so herdr-ctl reads what render draws. */
  shownView(snap) {
    const live = snap.live.live, seen = snap.seen.seen;
    const peers = this.lastAgent ? this.currentPeers(snap) : [];
    const scope = this.scopeFor(peers.length);
    const computer = scope === SCOPE_COMPUTER;
    const sections = computer ? this.currentSections(snap) : null;
    const openThread = computer && this.openId ? this.index?.threads?.[this.openId] || null : null;
    const openRow = !computer || !this.openId ? null : isRemoteThread(openThread)
      ? remoteRow(openThread, seen)
      : (this.currentLocalRows(snap).find((r) => r.threadId === this.openId) || null);
    const peerLanding = defaultPeerLanding(peers);
    const showPeerList = !computer && peers.length > 0 && (this.showAll !== null ? this.showAll : peerLanding.showList);
    const activePeer = computer
      ? (openRow?.kind === "local" ? openRow.peer : null)
      : showPeerList
        ? null
        : (peers.find((p) => p.threadId === this.selectedThreadId) ||
          (this.jumpPeerAddress ? peers.find((p) => p.peerAddress === this.jumpPeerAddress) : null) ||
          (peerLanding.threadId ? peers.find((p) => p.threadId === peerLanding.threadId) : null) ||
          null);
    const shownThreadId = computer ? (openRow ? this.openId : null) : (activePeer?.threadId ?? null);
    return { live, seen, peers, scope, computer, sections, openThread, openRow, showPeerList, activePeer, shownThreadId };
  }

  /** The threads for herdr-ctl (ui-surface.js): ids, addresses and which one is open. Never a message, a preview or a name taken from one. */
  uiRead() {
    const v = this.shownView({ live: this.liveSnapshot(), seen: this.seenSnapshot() });
    const id = v.shownThreadId, at = focused()?.terminal;
    // Not settled: a jump or a focus change the next draw follows, or a thread whose file hasn't been read.
    const pending = Boolean(this.waitingJump() || (at && at !== this.lastAgent) || (this.reloadingIdx && !this.lastRawIdx) ||
      (id && (this.loadedThreadId !== id || (this.refreshing.has(id) && !this.threadCache.has(id)))));
    const rows = v.computer ? flattenSections(v.sections, this.localOpen) : this.visiblePeers(v.peers);
    const space = spaces().find((s) => s.active)?.id, here = agents().filter((a) => a.space === space).map((a) => a.address);
    const { elements, outside, openOutside } = threadElements({ threads: this.index.threads, ids: rows.map((r) => r.threadId), openId: id, here, live: v.live });
    const open = openOutside ? "the open thread is outside this project" : id ? "a thread is open" : "no thread is open";
    return { pending, elements, info: [v.computer ? "My Computer" : "This agent", open, outside ? `${outside} outside this project, not listed` : ""].filter(Boolean).join(" · ") };
  }

  /** Load a thread the render pass wants shown, from cache when it can. */
  ensureLoaded(threadId, cx) {
    if (!threadId || threadId === this.loadedThreadId || threadId === this.loadingThreadId || checking()) return;
    const cached = this.threadCache.get(threadId);
    this.selectedThreadId = threadId;
    this.jumpPeerAddress = null;
    if (cached) {
      this.messages = cached.messages;
      this.loadedThreadId = threadId;
      this.queueImageCache(cached.messages, cx);
    }
    if (!cached || this.staleThreads.has(threadId)) {
      if (!cached) this.loadingThreadId = threadId;
      cx.spawn((acx) => this.refreshThreadFromDisk(threadId, acx));
    }
  }

  stepPeer(delta, cx) {
    if (this.currentScope() === SCOPE_COMPUTER) {
      this.moveCursor(delta, cx);
      if (this.openId && this.cursorId !== this.openId) this.openThread(this.cursorId, cx);
      return;
    }
    // The list's order, folded sections included: the open thread may sit in one.
    const peers = flattenPeerSections(this.peerSections(this.currentPeers()));
    if (peers.length <= 1) return;
    const idx = Math.max(0, peers.findIndex((p) => p.threadId === this.selectedThreadId));
    const next = peers[(idx + delta + peers.length) % peers.length];
    if (next) this.selectThread(next.threadId, cx);
  }

  leavePanel() {
    if (props()?.overlay) {
      closeOverlay(props().overlay);
      return;
    }
    if (this.lastPane) run("pane.focus", { pane: this.lastPane });
    else run("t3-tabs.panel-leave", {});
  }

  onCommand(c, cx) {
    if (c === "focus") {
      this.kbFocus = true;
      this.listFocus.focus();
      cx.notify();
    } else if (c === "refresh") {
      this.failedImages.clear();
      this.reloadIndex(cx, true);
    } else if (c === "next") {
      this.stepPeer(1, cx);
    } else if (c === "prev") {
      this.stepPeer(-1, cx);
    } else if (c === "all") {
      if (this.currentScope() === SCOPE_COMPUTER) return;
      const peers = this.currentPeers();
      const showList = this.showAll !== null ? this.showAll : defaultPeerLanding(peers).showList;
      if (showList) {
        const pick = peers.find((p) => p.threadId === this.peerCursorId) || this.visiblePeers(peers)[0] || peers[0];
        if (pick) this.selectThread(pick.threadId, cx);
      } else {
        this.backToPeerList(cx);
      }
    } else if (c === "scope") {
      this.setScope(otherScope(this.currentScope()), cx);
    }
  }

  /**
   * `ui` is what this render pass drew: `{ scope, mode: "list" | "remote" | "local" | "peers", showList, canBackToPeerList, jump, cursorJump }`.
   * `activePeer` is the 1:1 peer on screen, in either scope.
   */
  onKey(e, cx, activePeer, ui) {
    const k = String(e.key || "").toLowerCase();
    const computer = ui.scope === SCOPE_COMPUTER;
    // ⌘↵ jumps to the terminal behind what is selected.
    if (e.keystroke === "cmd-enter") {
      const target = ui.mode === "list" || (ui.mode === "peers" && ui.showList) ? ui.cursorJump : ui.jump;
      if (target) this.jumpTo(target, cx);
      cx.stop_propagation();
      return;
    }
    // Single-letter actions only on a bare key: ⌘A, ⌃⌥P and the like belong to the keymap, not to Chats.
    if (k !== "escape" && chordHeld(e.modifiers)) return;
    if (k === "tab") {
      this.kbFocus = true;
      topUpStops(this, cx);
      return;
    }
    this.kbFocus = true;
    topUpStops(this, cx);
    const done = () => cx.stop_propagation();
    if (k === "escape") {
      // Esc backs out one level at a time: inspector, open thread, then the panel.
      if (this.inspecting) this.closeInspector(cx);
      else if (computer && this.openId) this.closeThread(cx);
      else if (!computer && !ui.showList && ui.canBackToPeerList) {
        this.backToPeerList(cx);
      } else this.leavePanel();
      return done();
    }
    if (k === "s" || k === "m") {
      this.setScope(otherScope(ui.scope), cx);
      return done();
    }
    const inThread = ui.mode === "remote" || ui.mode === "local" || (ui.mode === "peers" && !ui.showList);
    if (k === "i" && inThread && this.messages.length > 0) {
      this.toggleInspector(cx);
      return done();
    }
    if (this.inspecting) return;
    const step = k === "down" || k === "j" ? 1 : k === "up" || k === "k" ? -1 : 0;
    if (ui.mode === "list") {
      if (step) this.moveCursor(step, cx);
      else if (k === "enter" || k === "space") this.openThread(this.cursorId, cx);
      else if (k === "f") this.setFilter(nextFilter(this.filter, e.modifiers?.shift ? -1 : 1), cx);
      else if (k === "l") this.toggleLocal(cx);
      else return;
      return done();
    }
    if (ui.mode === "peers" && ui.showList) {
      if (step) this.movePeerCursor(step, cx);
      else if ((k === "enter" || k === "space") && this.peerCursorId) this.selectThread(this.peerCursorId, cx);
      else if (k === "c" || k === "e") this.togglePeerSection("closed", cx);
      else if (k === "w") this.togglePeerSection("mine", cx);
      else if (k === "o") this.togglePeerSection("others", cx);
      else if (k === "a" && this.peerCursorId) this.selectThread(this.peerCursorId, cx);
      else return;
      return done();
    }
    if (inThread) {
      if (step) {
        this.moveMessage(step, cx);
        return done();
      }
      if ((k === "enter" || k === "space") && this.toggleSelectedMessageExpand(cx)) {
        return done();
      }
      if (ui.mode === "remote") return;
    }
    if (k === "a" && computer) return;
    if (k === "a") {
      this.backToPeerList(cx);
      cx.stop_propagation();
    } else if (k === "p" && activePeer && !activePeer.exited && !activePeer.external && activePeer.peerAddress !== "human") {
      run("terminal.peek", { terminal: activePeer.peerAddress });
      cx.stop_propagation();
    } else if (k === "f" && activePeer && !activePeer.exited && !activePeer.external && activePeer.peerAddress !== "human") {
      run("agent.focus", { terminal: activePeer.peerAddress });
      cx.stop_propagation();
    }
  }

  onKeyUp(e, cx) {
    if (String(e.key || "").toLowerCase() !== "tab") return;
    this.kbFocus = true;
    topUpStops(this, cx);
    const id = onStop(this);
    if (id) this.syncFocusTarget(id);
    cx.notify();
  }

  /** Keep list/message cursors and scroll position aligned with whichever stop Tab landed on. */
  syncFocusTarget(id) {
    if (id.startsWith("chats-row-")) {
      const threadId = id.slice("chats-row-".length);
      this.peerCursorId = threadId;
      const child = this.peerRowIndex.get(threadId);
      if (child !== undefined) this.scroll.scroll_to_item(child);
    } else if (id.startsWith("chats-urow-")) {
      const threadId = id.slice("chats-urow-".length);
      this.cursorId = threadId;
      const child = this.listRowIndex.get(threadId);
      if (child !== undefined) this.listScroll.scroll_to_item(child);
    } else if (id.startsWith("chats-msg-")) {
      const msgId = id.slice("chats-msg-".length);
      this.selMsgId = msgId;
      const child = this.msgRowIndex.get(msgId);
      if (child !== undefined) this.scroll.scroll_to_item(child);
    } else {
      const child = this.stopScrollIndex.get(id);
      if (child !== undefined) {
        const handle = this.openId || this.selectedThreadId ? this.scroll : (this.currentScope() === SCOPE_COMPUTER ? this.listScroll : this.scroll);
        handle.scroll_to_item(child);
      }
    }
  }

  setHot(id, on, cx) {
    const next = on ? id : (this.hot === id ? null : this.hot);
    if (next === this.hot) return;
    this.hot = next;
    cx.notify();
  }

  renderPeerRow(t, font, p, now, { inClosed = false } = {}) {
    const active = p.threadId === this.peerCursorId;
    const rowId = `chats-row-${p.threadId}`;
    const rootRing = Boolean(active && this.kbFocus && this.listFocus?.is_focused?.());
    const chipLabel = p.external
      ? "Bot"
      : p.exited
        ? (inClosed ? null : "Closed")
        : (programDisplayLabel(p.peerProgram) || null);
    const showAddr = !p.external && Boolean(p.peerAddress) && p.peerAddress !== "human" && p.peerAddress !== p.peerName;
    const prev = cleanPreviewMemo(p.lastPreview);
    const relTime = formatRelativeTime(p.lastAt, now);
    const row = h_flex()
      .id(rowId)
      .w_full()
      .flex_none()
      .px(8)
      .py(8)
      .gap(10)
      .items_center()
      .rounded(RADIUS.lg)
      .border_1()
      .border_color(active ? alpha(t.accent, "40") : "#00000000")
      .bg(active ? t.selected : "#00000000")
      .when(!active, (el) => el.hover((s) => s.bg(alpha(t.foreground, "09"))))
      .cursor_pointer()
      .role("button")
      .accessibility_label(`Open chat with ${p.peerName}`)
      .when(rootRing, (el) => el.aria_active_descendant())
      .on_click((_e, cx) => this.selectThread(p.threadId, cx))
      .child(
        div()
          .flex_none()
          .when(p.exited && !active, (el) => el.opacity(0.65))
          .child(programBadge(t, font, p.peerProgram, p.peerProgramObj, ROW.md, RADIUS.lg)),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(3)
          .child(
            h_flex()
              .w_full()
              .min_w(0)
              .gap(6)
              .items_center()
              .child(
                div()
                  .min_w(0)
                  .truncate()
                  .text_size(TEXT.title)
                  .when(active, (el) => el.font_semibold())
                  .when(!active, (el) => el.font_medium())
                  .text_color(active ? t.foreground : p.exited ? t.muted : t.foreground)
                  .child(p.peerName),
              )
              .when(showAddr, (el) =>
                el.child(withMono(font, div().flex_none().text_size(TEXT.micro).text_color(t.dim).child(p.peerAddress))),
              )
              .when(Boolean(chipLabel), (el) => el.child(U.quietChip(t, chipLabel)))
              .child(div().flex_1().min_w(4))
              .when(Boolean(relTime), (el) =>
                el.child(withMono(font, div().flex_none().text_size(TEXT.label).text_color(t.dim).child(relTime))),
              ),
          )
          .child(
            h_flex()
              .w_full()
              .min_w(0)
              .gap(6)
              .items_center()
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(TEXT.body)
                  .text_color(t.dim)
                  .child(prev.text || `${p.count} ${p.count === 1 ? "message" : "messages"}`),
              ),
          ),
      );
    const wrapped = stop(this, t, rowId, row, RADIUS.lg, { act: (cx) => this.selectThread(p.threadId, cx) });
    return rootRing ? withFocusRing(wrapped, t, RADIUS.lg) : wrapped;
  }

  renderAllList(t, font, peers) {
    const now = Date.now();
    const sections = this.peerSections(peers);
    const items = [];
    const rowIndex = new Map();

    if (sections.every((sec) => sec.id === "closed")) {
      items.push(
        h_flex()
          .w_full()
          .px(10)
          .py(10)
          .mt(4)
          .rounded(RADIUS.lg)
          .bg(alpha(t.foreground, "05"))
          .border_1()
          .border_color(alpha(t.foreground, "0d"))
          .child(div().text_size(TEXT.body).text_color(t.dim).child("No active chats right now")),
      );
    }

    for (const { id, label, foldable, peers: rows } of sections) {
      const open = !foldable || !this.foldedPeers.has(id);
      if (foldable) this.stopScrollIndex.set(`chats-section-${id}`, items.length);
      items.push(
        U.sectionLabel(t, KIT, id, label, String(rows.length), {
          first: items.length === 0,
          onClick: foldable ? (cx) => this.togglePeerSection(id, cx) : null,
          open: foldable ? open : null,
          view: this,
        }),
      );
      if (!open) continue;
      for (const p of rows) {
        rowIndex.set(p.threadId, items.length);
        items.push(this.renderPeerRow(t, font, p, now, { inClosed: id === "closed" }));
      }
    }

    this.peerRowIndex = rowIndex;
    return v_flex()
      .id("chats-all-list")
      .flex_1()
      .min_h(0)
      .w_full()
      .px(8)
      .pt(4)
      .pb(10)
      .gap(2)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll)
      .children(items);
  }

  renderAttachment(t, font, att, key, { compact = false, first = false } = {}) {
    if (!att) return null;
    const attId = `chat-att-${key}`;
    const hot = this.hot === attId;
    const sizeLabel = formatBytes(att.size);
    const relImg = att.isImage && att.path ? this.cachedImages.get(att.path) : null;
    const imgFailed = Boolean(att.isImage && att.path && this.failedImages.has(att.path));
    const topMargin = first && compact ? 0 : 6;

    if (att.isImage) {
      const card = v_flex()
        .id(attId)
        .when(topMargin > 0, (el) => el.mt(topMargin))
        .w(260)
        .max_w_full()
        .rounded(RADIUS.md)
        .overflow_hidden()
        .bg(t.background)
        .border_1()
        .border_color(hot ? alpha(t.foreground, "28") : t.border)
        .cursor_pointer()
        .role("button")
        .accessibility_label(`Open image ${att.name || ""}`.trim())
        .on_hover((on, cx) => this.setHot(attId, on, cx))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.openInFiles(att.path);
        })
        .child(
          h_flex()
            .w_full()
            .h(160)
            .items_center()
            .justify_center()
            .overflow_hidden()
            .bg(t.background)
            .child(
              relImg
                ? image(relImg).size_full()
                : div().text_size(TEXT.label).text_color(t.dim).child(imgFailed ? "Image unavailable" : "Loading preview…"),
            ),
        )
        .child(
          h_flex()
            .w_full()
            .px(8)
            .py(5)
            .gap(6)
            .items_center()
            .justify_between()
            .bg(t.surface)
            .border_t_1()
            .border_color(t.border)
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(TEXT.label)
                .font_medium()
                .text_color(hot ? t.foreground : t.muted)
                .child(att.name || "image"),
            )
            .child(
              h_flex()
                .flex_none()
                .gap(5)
                .items_center()
                .when(Boolean(sizeLabel), (el) =>
                  el.child(withMono(font, div().text_size(TEXT.label).text_color(t.dim).child(sizeLabel))),
                )
                .child(
                  svg(`${MOD}/icons/external-link.svg`)
                    .size(11)
                    .flex_none()
                    .text_color(hot ? t.foreground : t.dim)
                    .opacity(hot ? 1 : 0.65),
                ),
            ),
        );
      return stop(this, t, attId, card, RADIUS.md, { act: () => this.openInFiles(att.path) });
    }

    const fileCard = h_flex()
      .id(attId)
      .when(topMargin > 0, (el) => el.mt(topMargin))
      .min_w(180)
      .max_w_full()
      .p(7)
      .gap(8)
      .items_center()
      .rounded(RADIUS.md)
      .bg(t.background)
      .border_1()
      .border_color(hot ? alpha(t.foreground, "24") : t.border)
      .hover((s) => s.bg(t.hover))
      .cursor_pointer()
      .role("button")
      .accessibility_label(`Open file ${att.name || ""}`.trim())
      .on_hover((on, cx) => this.setHot(attId, on, cx))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.openInFiles(att.path);
      })
      .child(
        h_flex()
          .size(28)
          .flex_none()
          .items_center()
          .justify_center()
          .rounded(RADIUS.sm)
          .bg(alpha(t.foreground, "0c"))
          .child(svg(`${MOD}/icons/paperclip.svg`).size(13).text_color(hot ? t.foreground : t.muted)),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(div().truncate().text_size(TEXT.body).font_medium().text_color(t.foreground).child(att.name || "attachment"))
          .when(Boolean(sizeLabel), (el) =>
            el.child(withMono(font, div().text_size(TEXT.label).text_color(t.dim).child(sizeLabel))),
          ),
      )
      .child(
        svg(`${MOD}/icons/external-link.svg`)
          .size(11)
          .flex_none()
          .text_color(hot ? t.foreground : t.dim)
          .opacity(hot ? 0.95 : 0.45),
      );
    return stop(this, t, attId, fileCard, RADIUS.md, { act: () => this.openInFiles(att.path) });
  }

  renderMessages(t, font, me, peer, live) {
    const { visible, hiddenCount, annotated } = this.annotatedWindow(this.messages, this.msgWindow);
    const items = [];
    const msgIndex = new Map();
    const expandKeys = new Map();

    if (hiddenCount > 0) {
      const loadMore = (cx) => {
        const willClear = hiddenCount <= DEFAULT_MSG_WINDOW;
        this.msgWindow += DEFAULT_MSG_WINDOW;
        if (willClear && this.kbFocus) this.listFocus.focus();
        cx.notify();
      };
      this.stopScrollIndex.set("chats-load-earlier", items.length);
      items.push(
        h_flex()
          .w_full()
          .py(4)
          .justify_center()
          .child(
            stop(
              this,
              t,
              "chats-load-earlier",
              button(t, "chats-load-earlier", {
                variant: "outline",
                text: `Show ${Math.min(hiddenCount, DEFAULT_MSG_WINDOW)} earlier (${hiddenCount} hidden)`,
                act: loadMore,
              }),
              RADIUS.lg,
              { act: loadMore },
            ),
          ),
      );
    }

    for (let i = 0; i < annotated.length; i++) {
      const { message: m, day, dayBreak, sameAsPrev } = annotated[i];
      if (dayBreak) items.push(U.dayDivider(t, KIT, day, i > 0));

      const isHuman = m.from === "human" || m.fromAddress === "human";
      const isMe = !isHuman && (m.from === peer.myId || (m.fromAddress || addressOfParticipant(m.from)) === me.address);
      const rightSide = isMe || isHuman;
      const storedSender = this.index?.agents?.[m.from] || null;
      // Use resolved peerName (handles live tabs & recovered historical worker names without Lead collisions).
      const senderName = isHuman
        ? "You"
        : isMe
          ? (me.name || peer.myStoredName || storedSender?.name || m.fromName)
          : (peer.peerName || storedSender?.name || m.fromName);
      const senderProgram = isHuman
        ? "human"
        : (m.fromProgram || storedSender?.program || (isMe ? (peer.myStoredProgram || me.programKey) : peer.peerProgram));
      const sameProgramAsLiveMe = isMe && normalizeProgram(senderProgram) === normalizeProgram(me.programKey);
      const senderProgramObj = isHuman
        ? null
        : isMe
          ? (sameProgramAsLiveMe ? me.program : null)
          : (!peer.exited && normalizeProgram(senderProgram) === normalizeProgram(peer.peerProgram) ? peer.peerProgramObj : null);
      const nameColor = isHuman ? t.ansi2 : isMe ? t.accent : t.foreground;
      const selected = Boolean(this.selMsgId) && m.id === this.selMsgId;
      const bubbleBg = isHuman ? alpha(t.ansi2, "14") : isMe ? alpha(t.accent, "14") : t.surface;
      const bubbleBorder = selected
        ? alpha(t.accent, "88")
        : isHuman
          ? alpha(t.ansi2, "30")
          : isMe
            ? alpha(t.accent, "32")
            : alpha(t.foreground, "14");

      const atts = Array.isArray(m.attachments) ? m.attachments : [];
      const showText = Boolean(m.text) && !isSyntheticPutMessage(m, atts);
      const isMediaOnly = !showText && atts.length > 0 && atts.every((a) => a?.isImage);
      const isFilesOnly = !showText && atts.length > 0 && !isMediaOnly;
      const mv = showText ? messageView(m) : null;
      const parsed = mv ? mv.parsed : null;
      const bodyText = mv ? mv.bodyText : (m.text || "");
      const headerStrip = parsed ? U.structuredHeaderStrip(t, font, KIT, parsed, senderName) : null;
      const expandKey = `${peer.threadId || "local"}:${m.id || i}:${i}`;
      if (mv && mv.clip.truncated) expandKeys.set(m.id, expandKey);

      // Top-aligned 24px avatar on the first message of each sender burst; clean blank gutter on continuations.
      const avatarId = `chat-avatar-${i}`;
      const avatarHot = this.hot === avatarId;
      const senderExited = !isMe && !isHuman && peer.exited;
      const senderBot = !isMe && !isHuman && peer.external;
      const avatarSlot = sameAsPrev
        ? div().w(24).h(24).flex_none()
        : Popup.new(
            `tip-${avatarId}`,
            div()
              .id(avatarId)
              .mt(2)
              .flex_none()
              .on_hover((on, cx) => this.setHot(avatarId, on, cx))
              .child(programBadge(t, font, senderProgram, senderProgramObj, ROW.sm, RADIUS.md)),
          )
            .anchor(rightSide ? "bottom_right" : "bottom_left")
            .when(avatarHot, (pop) =>
              pop.content(
                h_flex()
                  .id(`tip-body-${avatarId}`)
                  .mb(4)
                  .px(8)
                  .py(4)
                  .gap(5)
                  .items_center()
                  .rounded(RADIUS.md)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.chrome)
                  .shadow_md()
                  .child(div().text_size(TEXT.body).font_medium().text_color(t.foreground).child(senderName))
                  .when(senderExited || senderBot, (el) =>
                    el.child(div().text_size(TEXT.label).text_color(t.dim).child(senderBot ? "Bot" : "Closed")),
                  ),
              ),
            );

      const clockText = formatClock(m.ts);
      const metaRow = !sameAsPrev
        ? h_flex()
            .max_w_full()
            .px(2)
            .gap(6)
            .items_center()
            .when(rightSide, (el) => el.justify_end())
            .child(
              div()
                .max_w(190)
                .truncate()
                .text_size(TEXT.body)
                .font_semibold()
                .text_color(nameColor)
                .child(senderName),
            )
            .when(Boolean(clockText), (el) =>
              el.child(withMono(font, div().flex_none().text_size(TEXT.label).text_color(t.dim).child(clockText))),
            )
        : null;

      const msgItemIdx = items.length;
      const msgStopId = `chats-msg-${m.id ?? i}`;
      const msgSummary = cleanPreviewMemo(bodyText).text.slice(0, 80);
      const msgLabel = [
        `Message from ${senderName}`,
        clockText || null,
        msgSummary || (atts.length ? `${atts.length} ${atts.length === 1 ? "attachment" : "attachments"}` : null),
      ].filter(Boolean).join(" · ");
      if (mv && mv.clip.truncated) {
        this.stopScrollIndex.set(`chats-expand-${expandKey.replace(/[^a-zA-Z0-9_-]/g, "_")}`, msgItemIdx);
      }
      atts.forEach((_att, j) => this.stopScrollIndex.set(`chat-att-${i}-${j}`, msgItemIdx));

      const bubbleEl = v_flex()
        .id(`chats-lmsg-${i}`)
        .max_w_full()
        .when(isMediaOnly, (el) => el.p(4))
        .when(isFilesOnly, (el) => el.p(5))
        .when(!isMediaOnly && !isFilesOnly, (el) => el.px(16).py(13))
        .rounded(RADIUS.lg)
        .bg(bubbleBg)
        .border_1()
        .border_color(bubbleBorder)
        .cursor_pointer()
        .on_click((_e, cx) => this.selectMessage(m.id, cx))
        .when(Boolean(headerStrip), (el) => el.child(headerStrip))
        .when(showText, (el) =>
          el.child(
            U.messageParagraphs(this, t, font, KIT, bodyText, {
              mentionHighlight: false,
              expandKey,
              mv,
            }),
          ),
        )
        .children(
          atts
            .map((att, j) => this.renderAttachment(t, font, att, `${i}-${j}`, { compact: !showText, first: j === 0 }))
            .filter(Boolean),
        );
      const bubble = stop(this, t, msgStopId, bubbleEl, RADIUS.lg, {
        role: "button",
        label: msgLabel,
        selected,
        act: (cx) => {
          this.selMsgId = m.id;
          if (mv && mv.clip.truncated) this.toggleExpandMessage(expandKey, cx);
          else cx.notify();
        },
      });

      const bubbleCol = v_flex()
        .min_w(0)
        .max_w(640)
        .gap(4)
        .when(rightSide, (el) => el.items_end())
        .when(!rightSide, (el) => el.items_start())
        .when(Boolean(metaRow), (el) => el.child(metaRow))
        .child(bubble);

      msgIndex.set(m.id, items.length);
      items.push(
        h_flex()
          .w_full()
          .when(!sameAsPrev && i > 0 && !dayBreak, (el) => el.mt(14))
          .when(sameAsPrev, (el) => el.mt(6))
          .when(rightSide, (el) => el.pl(28).justify_end())
          .when(!rightSide, (el) => el.pr(28).justify_start())
          .gap(10)
          .items_start()
          .when(!rightSide, (el) => el.child(avatarSlot).child(bubbleCol))
          .when(rightSide, (el) => el.child(bubbleCol).child(avatarSlot)),
      );
    }

    this.msgRowIndex = msgIndex;
    this.visibleMsgIds = visible.map((m) => m.id);
    this.visibleMsgExpandKeys = expandKeys;

    return v_flex()
      .id("chats-stream")
      .flex_1()
      .min_h(0)
      .w_full()
      .px(12)
      .py(10)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll)
      .children(items);
  }

  renderEmpty(t, meName, isShell = false) {
    const title = isShell
      ? "No agent running in this tab"
      : meName
        ? "No agent chats yet"
        : "Focus an agent to view its chats";
    const helper = isShell
      ? "Chats belong to each agent session. Press s to browse My Computer history."
      : meName
        ? `Messages between ${meName} and other agents through hc send appear here.`
        : "Messages sent or received through hc send appear here as 1:1 threads.";
    return blank(t, "chats-empty", { icon: `${MOD}/icons/message-square.svg`, title, hint: helper }).flex_1().min_h(0);
  }

  render(cx) {
    const t = theme();
    const font = settings()?.font_family ?? "JetBrains Mono";
    const overlay = Boolean(props()?.overlay);
    this.stopScrollIndex = new Map();
    beginStops(this);
    if (this.panelFocused != null && this.panelFocused !== this.lastPanelFocused) {
      this.lastPanelFocused = this.panelFocused;
      this.kbFocus = true;
    }

    if (!checking()) {
      const changed = this.applyFocusAndJump();
      if (changed && !this.lastRawIdx && !this.reloadingIdx) {
        cx.spawn((cx) => this.reloadIndex(cx, false));
      }
    }

    const snap = checking()
      ? { live: { live: new Map(), key: "" }, seen: { seen: {}, key: "" } }
      : { live: this.liveSnapshot(), seen: this.seenSnapshot() };
    const shown = this.shownView(snap);
    const { live, seen, scope, computer, sections, openThread, showPeerList, activePeer, shownThreadId } = shown;
    const myLive = this.lastAgent ? live.get(this.lastAgent) : null;
    if (!checking() && this.lastAgent && myLive?.isAgent) {
      this.probeFgPid(this.lastAgent, cx, false);
    }

    const me = this.lastAgent
      ? {
          address: this.lastAgent,
          isShell: Boolean(myLive?.isShell || (myLive && !myLive.isAgent)),
          live: Boolean(myLive && !myLive.isShell && myLive.isAgent),
          name: myLive?.title || myLive?.name || this.lastAgent,
          programKey: myLive?.programKey || null,
          program: myLive?.program || null,
        }
      : null;

    const { peers, openRow } = shown;

    // My Computer: the list, or the thread opened from it.
    let cursorJump = null;
    if (computer) {
      const flat = flattenSections(sections, this.localOpen);
      if (!flat.some((r) => r.threadId === this.cursorId)) this.cursorId = flat[0]?.threadId ?? null;
      const cursorRow = flat.find((r) => r.threadId === this.cursorId) || null;
      const cursorAddr = cursorRow
        ? (cursorRow.kind === "local"
          ? (cursorRow.external || cursorRow.peer?.exited ? null : cursorRow.peer?.peerAddress || null)
          : (cursorRow.wake?.address || cursorRow.via))
        : null;
      cursorJump = cursorAddr && live.has(cursorAddr) ? cursorAddr : null;
      // The thread is gone (index rewritten, or its last live side exited): fall back to the list.
      if (this.openId && !openRow && this.lastRawIdx) this.openId = null;
    }
    const remoteOpen = Boolean(openRow && openRow.kind !== "local");
    const localOpen = Boolean(openRow && openRow.kind === "local");

    const { exited: exitedPeers } = partitionPeers(peers);
    if (!computer && showPeerList) {
      const flatPeers = this.visiblePeers(peers);
      if (!flatPeers.some((p) => p.threadId === this.peerCursorId)) this.peerCursorId = flatPeers[0]?.threadId ?? null;
      const cursorPeer = flatPeers.find((p) => p.threadId === this.peerCursorId) || null;
      cursorJump = cursorPeer && !cursorPeer.exited && !cursorPeer.external && live.has(cursorPeer.peerAddress)
        ? cursorPeer.peerAddress
        : null;
    }

    if (!checking() && activePeer && !activePeer.exited && !activePeer.external && activePeer.peerAddress !== "human") {
      this.probeFgPid(activePeer.peerAddress, cx, false);
    }

    this.ensureLoaded(shownThreadId, cx);
    const loaded = Boolean(shownThreadId) && this.loadedThreadId === shownThreadId;
    const messages = loaded ? this.messages : [];

    const jumpAddr = remoteOpen ? threadJumpAddress(openThread, messages) : null;
    const jump = jumpAddr ? { address: jumpAddr, live: live.has(jumpAddr) } : null;
    const mode = !computer ? "peers" : remoteOpen ? "remote" : localOpen ? "local" : "list";
    const inThread = remoteOpen || localOpen || (mode === "peers" && Boolean(me && activePeer) && !showPeerList);
    const canBackToPeerList = mode === "peers" && (peers.length > 1 || Boolean(activePeer?.exited));

    const headerMeta = inThread
      ? threadHeaderMeta({
          mode: remoteOpen ? "remote" : mode,
          row: openRow,
          thread: openThread,
          me: localOpen ? openRow.me : me,
          peer: activePeer,
          jump,
          live,
        })
      : null;

    const ui = {
      scope,
      mode,
      showList: showPeerList,
      canBackToPeerList,
      jump: headerMeta?.jumpAddress || (jump?.live ? jump.address : null),
      cursorJump,
    };

    if (this.inspecting && (messages.length === 0 || mode === "list" || (mode === "peers" && showPeerList))) this.inspecting = false;
    const inspected = this.inspecting
      ? (messages.find((m) => m.id === this.selMsgId) || messages[messages.length - 1])
      : null;
    const inspectedThread = inspected ? (this.index?.threads?.[shownThreadId] || null) : null;

    if (inThread && this.pendingScrollEnd && messages.length > 0) {
      // Open a transcript at its newest message. Day rules and the "earlier" button sit before it, so aim past the end.
      this.pendingScrollEnd = false;
      this.scroll.scroll_to_item(messages.length + 64);
    }

    let hints;
    let note = null;
    if (inspected) {
      hints = [["i", "close"], ["esc", "back"]];
    } else if (mode === "list") {
      hints = [["↑↓", "move"], ["↵", "open"], ["f", "filter"], ["s", "scope"]];
    } else if (inThread) {
      note = headerMeta?.readOnlyNote || null;
      // Enter expands a message on screen, so only the drawn window matters for the hint.
      const anyExpandable = this.anyExpandable(this.annotatedWindow(messages, this.msgWindow).visible);
      hints = [
        ...(anyExpandable ? [["↵", "expand"]] : []),
        ...(messages.length > 0 ? [["i", "inspect"]] : []),
        ...(headerMeta?.jumpAddress ? [["⌘↵", headerMeta.jumpAddress]] : []),
        ["esc", computer || canBackToPeerList ? "back" : "terminal"],
      ];
    } else {
      hints = [
        ...(peers.length > 0 ? [["↑↓", "move"], ["↵", "open"]] : []),
        ...(exitedPeers.length > 0 ? [["c", "closed"]] : []),
        ["s", "scope"],
      ];
    }

    const tree = v_flex()
      .id("chats-root")
      .size_full()
      .bg(t.background)
      .key_context("chats")
      .track_focus(this.listFocus)
      .on_mouse_down("left", (_e, cx) => {
        this.kbFocus = false;
        this.listFocus.focus();
        cx.notify();
      })
      .on_key_down((e, cx) => this.onKey(e, cx, activePeer, ui))
      .on_key_up((e, cx) => this.onKeyUp(e, cx))
      .when(overlay, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .h(36)
            .px(12)
            .items_center()
            .justify_between()
            .bg(t.chrome)
            .border_b_1()
            .border_color(t.border)
            .child(div().text_size(TEXT.title).font_semibold().text_color(t.foreground).child("Agent Chat"))
            .child(
              stop(
                this,
                t,
                "chats-overlay-close",
                button(t, "chats-overlay-close", { icon: `${MOD}/icons/x.svg`, label: "Close Agent Chat", act: () => closeOverlay(props().overlay) }),
                RADIUS.lg,
                { act: () => closeOverlay(props().overlay) },
              ),
            ),
        ),
      )
      // Scope bar is rendered ONLY in List / Empty views — never stacked on top of an open thread.
      .when(!inThread, (el) =>
        el.child(U.scopeBar(this, t, font, KIT, scope, me && !me.isShell ? me.name : null)),
      )
      // This agent: peer list (Active + collapsible Exited) or unified single-header thread view.
      .when(!computer && Boolean(me && peers.length > 0) && showPeerList, (el) =>
        el.child(this.renderAllList(t, font, peers)),
      )
      .when(!computer && Boolean(me && activePeer) && !showPeerList, (el) =>
        el
          .child(
            U.threadHeader(this, t, font, KIT, {
              mode: "peers",
              me,
              peer: activePeer,
              live,
              hasMessages: messages.length > 0,
              onBack: (cx) => {
                if (canBackToPeerList) {
                  this.backToPeerList(cx);
                } else {
                  this.setScope(SCOPE_COMPUTER, cx);
                }
              },
              onPeek: (cx) => {
                run("terminal.peek", { terminal: activePeer.peerAddress });
                cx.notify();
              },
            }),
          )
          .child(
            inspected
              ? U.inspector(this, t, font, KIT, inspected, inspectedThread, live)
              : this.renderMessages(t, font, me, activePeer, live),
          ),
      )
      .when(!computer && (!me || peers.length === 0), (el) =>
        el.child(this.renderEmpty(t, me?.isShell ? null : (me?.name || null), Boolean(me?.isShell))),
      )
      // My Computer: list view.
      .when(mode === "list", (el) => {
        const any = sections.channels.length + sections.remote.length + sections.local.length > 0;
        return el
          .child(U.filterBar(this, t, KIT, sections))
          .child(any ? U.computerList(this, t, font, KIT, sections, this.localOpen) : U.computerEmpty(t, KIT, this.filter));
      })
      // My Computer: remote TalkTo thread (unified single header).
      .when(remoteOpen, (el) =>
        el
          .child(
            U.threadHeader(this, t, font, KIT, {
              mode: "remote",
              row: openRow,
              thread: openThread,
              jump,
              live,
              hasMessages: messages.length > 0,
              onBack: (cx) => this.closeThread(cx),
            }),
          )
          .child(
            inspected
              ? U.inspector(this, t, font, KIT, inspected, inspectedThread, live)
              : U.remoteStream(this, t, font, KIT, openThread, messages, live),
          ),
      )
      // My Computer: local or bot thread (unified single header — no triple bar stack!).
      .when(localOpen, (el) =>
        el
          .child(
            U.threadHeader(this, t, font, KIT, {
              mode: "local",
              row: openRow,
              me: openRow.me,
              peer: openRow.peer,
              live,
              hasMessages: messages.length > 0,
              onBack: (cx) => this.closeThread(cx),
              onPeek: (cx) => {
                run("terminal.peek", { terminal: openRow.peer.peerAddress });
                cx.notify();
              },
            }),
          )
          .child(
            inspected
              ? U.inspector(this, t, font, KIT, inspected, inspectedThread, live)
              : this.renderMessages(t, font, openRow.me, openRow.peer, live),
          ),
      )
      .child(U.footer(t, font, KIT, hints, note));
    reclaimStops(this);
    return tree;
  }
}
