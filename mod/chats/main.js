// Herdr Chats: fast, read-only viewer for agent conversations, in herdr-t3's right panel.
// Two scopes: "This terminal" (the focused agent's 1:1 hc threads) and "My Computer" (everything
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
  terminals,
  theme,
  watchFolder,
  window as appWindow,
} from "herdr";
import { askPanelFocus, slotInFront, watchPanelFocus } from "./panel-focus.js";
import * as U from "./unified.js";
import {
  DEFAULT_MSG_WINDOW,
  JUMP_KEY,
  SCOPE_COMPUTER,
  SCOPE_TERMINAL,
  SEEN_KEY,
  addressOfParticipant,
  botIconFor,
  chordHeld,
  computerSections,
  dayBounds,
  defaultScope,
  flattenSections,
  isRemoteThread,
  isRemoteThreadId,
  localRows,
  nextFilter,
  otherScope,
  parseRemoteThread,
  remoteRow,
  threadJumpAddress,
  formatBytes,
  formatClock,
  formatDayFast,
  harnessGlyph,
  normalizeProgram,
  parseIndex,
  parseThread,
  peersForAgent,
  probePidFromHcInfo,
  windowMessages,
} from "./model.js";

const MOD = "mods/chats";
const STORE_REL = ".local/state/herdr-chats";
const IMAGE_CACHE = "cache/chats";
const MAX_CACHED_THREADS = 30;
const MAX_CACHED_IMAGES = 64;
const sh = (script, args = []) => exec("sh", ["-c", script, "sh", ...args]);

function alpha(hex, a) {
  if (typeof hex !== "string") return "#ffffff18";
  const clean = hex.replace(/^#/, "");
  if (clean.length === 6) return `#${clean}${a}`;
  if (clean.length === 8) return `#${clean.slice(0, 6)}${a}`;
  return hex;
}

const withMono = (font, el) => el.font_family(font);

function keycap(label, t, font) {
  return div()
    .min_w(17)
    .h(17)
    .px(4)
    .flex()
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(4)
    .bg(t.surface)
    .border_1()
    .border_color(alpha(t.foreground, "14"))
    .font_family(font)
    .text_size(10.5)
    .font_medium()
    .text_color(t.muted)
    .child(label);
}

function programBadge(t, font, programKey, programObj, size = 16, radius = 4) {
  if (programObj?.icon) {
    const iconSize = size >= 20 ? size - 6 : size - 2;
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
      .child(image(botIcon).size(size));
  }
  const g = harnessGlyph(programKey);
  const toneColor = t[g.tone] ?? t.muted;
  return h_flex()
    .size(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(radius)
    .bg(alpha(toneColor, "1f"))
    .child(withMono(font, div().text_size(size <= 16 ? 9.5 : 10.5).font_semibold().text_color(toneColor).child(g.text)));
}

/** What unified.js needs from this file to draw in the same visual language. */
const KIT = { MOD, alpha, withMono, keycap, programBadge };

function isSyntheticPutMessage(m, atts) {
  if (!atts.length) return false;
  if (m.kind === "put") return true;
  if (atts.length === 1 && atts[0]?.name && typeof m.text === "string" && m.text.trim() === `Sent file ${atts[0].name}`) {
    return true;
  }
  return false;
}

function statusColor(t, status) {
  if (status === "working") return t.working;
  if (status === "blocked") return t.blocked;
  if (status === "done" || status === "idle") return t.ansi2;
  if (status === "human" || status === "external") return t.ansi6 ?? t.accent;
  return t.dim;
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
    map.set(term.address, {
      address: term.address,
      name: term.name || term.title || term.address,
      title: term.title || term.name || term.address,
      status: term.status || null,
      isShell,
      isAgent,
      turn: Number.isFinite(Number(term.turn)) ? Number(term.turn) : null,
      sessionId: extractSessionLabel(term.labels),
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
    map.set(a.address, {
      ...prev,
      address: a.address,
      name: a.pane_name || a.tab_name || prev.name || a.address,
      title: a.pane_name || a.tab_name || a.title || prev.title || a.address,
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
    this.showAll = false;
    this.msgWindow = DEFAULT_MSG_WINDOW;
    this.hot = null;

    this.index = parseIndex(null);
    this.lastRawIdx = null;
    this.fgPids = new Map(); // address -> live foreground agent pid (or null when shell)
    this.fgPidCheckedAt = new Map();
    this.probingPids = new Set();
    this.threadCache = new Map(); // LRU: threadId -> { raw, messages }
    this.messages = [];
    this.loadedThreadId = null;
    this.loadingThreadId = null;
    this.loadSeq = 0;
    this.reloadingIdx = false;

    this.folderWatch = null;
    this.cachedImages = new Map(); // Cross-thread LRU: absPath -> relPath
    this.failedImages = new Set();
    this.inFlightImages = new Set();
    this.cacheId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.cacheSerial = 0;
    this.listFocus = cx.focus_handle();
    this.scroll = ScrollHandle.new();

    // Unified view. `scope` stays null (automatic) until the person picks one.
    this.scope = null;
    this.filter = "all";
    this.localOpen = false;
    this.cursorId = null; // row under the keyboard cursor in the My Computer list
    this.openId = null; // thread open from the My Computer list
    this.selMsgId = null; // selected message in a remote thread (null: the newest)
    this.inspecting = false;
    this.pendingScrollEnd = false;
    this.listScroll = ScrollHandle.new();
    this.listRowIndex = new Map();
    this.msgRowIndex = new Map();
    this.visibleMsgIds = [];
    this.asyncCx = null;

    if (checking()) return;
    // Overlay: take the keyboard on mount. Panel: watch for ⌘2 / ⌃Tab requests from init, since a hidden copy isn't redrawn.
    if (p?.overlay) cx.timer.after(0, () => this.listFocus.focus());
    else watchPanelFocus(this, "chats", cx, () => this.listFocus);

    cx.spawn(async (acx) => {
      this.asyncCx = acx;
      await this.reloadIndex(acx, true);
    });
    cx.spawn(async (acx) => {
      this.asyncCx = acx;
      for (;;) {
        const c = await nextCommand();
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

          const activeRel = this.selectedThreadId ? `/threads/${this.selectedThreadId}.jsonl` : null;
          let needIndex = false;
          let needActiveThread = false;
          for (const p of changed) {
            if (p === this.storeDir || p.endsWith("/index.json")) {
              needIndex = true;
            } else if (activeRel && p.endsWith(activeRel)) {
              needActiveThread = true;
            } else if (p.includes("/threads/") && p.endsWith(".jsonl")) {
              // Evict changed background thread from cache so next switch reads fresh data.
              const m = /\/threads\/([^/]+)\.jsonl$/.exec(p);
              if (m && m[1] !== this.selectedThreadId) this.threadCache.delete(m[1]);
            }
          }
          if (needIndex) await this.reloadIndex(acx, needActiveThread);
          else if (needActiveThread && this.selectedThreadId) await this.refreshThreadFromDisk(this.selectedThreadId, acx);
        } catch {
          await acx.sleep(3000);
        }
      }
    });

    // Slow visibility-gated safety fallback (30s) in case the folder was created after mount.
    cx.timer.every(30_000, (tcx) => {
      if (appWindow()?.visible === false || !this.isPanelVisible()) return;
      tcx.spawn((acx) => this.reloadIndex(acx, false));
    });
  }

  async close() {
    this.closed = true;
    try { this.folderWatch?.cancel(); } catch { /* ignore */ }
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

  /** Safe thread reader that gracefully falls back to tailing the last 200 lines if >1 MiB. */
  async readThreadFile(threadId) {
    const file = `${this.storeDir}/threads/${threadId}.jsonl`;
    try {
      return await readTextFile(file);
    } catch {
      try {
        const res = await exec("tail", ["-n", "200", file]);
        return res.code === 0 ? res.stdout : null;
      } catch {
        return null;
      }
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

  applyFocusAndJump() {
    const jump = shared(JUMP_KEY);
    if (jump && Number(jump.n) > this.lastJumpN && Date.now() - Number(jump.at || 0) < 10_000) {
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
        this.showAll = false;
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

  async reloadIndex(cx, forceThreadRefresh = false) {
    if (this.reloadingIdx || this.closed) return;
    this.reloadingIdx = true;
    try {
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
      }

      const live = liveTerminalMap(this.fgPids);
      const seen = shared(SEEN_KEY) ?? {};
      const peers = this.lastAgent ? peersForAgent(this.index, this.lastAgent, live, seen) : [];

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

      const hit =
        peers.find((p) => p.threadId === this.selectedThreadId) ||
        (this.jumpPeerAddress ? peers.find((p) => p.peerAddress === this.jumpPeerAddress) : null) ||
        peers[0];
      const switched = hit.threadId !== this.loadedThreadId;
      this.selectedThreadId = hit.threadId;
      this.jumpPeerAddress = null;

      if (idxChanged || switched || forceThreadRefresh) {
        await this.refreshThreadFromDisk(hit.threadId, cx);
      }
    } finally {
      this.reloadingIdx = false;
    }
  }

  /** Instant switch from in-memory cache + non-blocking disk refresh. */
  selectThread(threadId, cx) {
    this.selectedThreadId = threadId;
    this.showAll = false;
    this.msgWindow = DEFAULT_MSG_WINDOW;
    this.hot = null;

    const cached = this.threadCache.get(threadId);
    if (cached) {
      this.messages = cached.messages;
      this.loadedThreadId = threadId;
      this.queueImageCache(cached.messages, cx);
      const tInfo = this.index?.threads?.[threadId];
      if (tInfo?.lastAt) this.markSeen(threadId, tInfo.lastAt);
      cx.notify();
    } else {
      // Paint switched peer tab immediately while disk read runs.
      this.messages = [];
      this.loadedThreadId = threadId;
      cx.notify();
    }

    this.runAsync(cx, (acx) => this.refreshThreadFromDisk(threadId, acx));
  }

  async refreshThreadFromDisk(threadId, cx) {
    if (!threadId || this.closed) return;
    const seq = ++this.loadSeq;
    this.loadingThreadId = threadId;
    try {
      const rawThread = await this.readThreadFile(threadId);
      if (this.closed || seq !== this.loadSeq || this.selectedThreadId !== threadId) return;

      const cached = this.threadCache.get(threadId);
      if (cached && cached.raw === rawThread && this.loadedThreadId === threadId && this.messages === cached.messages) {
        const tInfo = this.index?.threads?.[threadId];
        if (tInfo?.lastAt) this.markSeen(threadId, tInfo.lastAt);
        return;
      }

      const remote = isRemoteThread(this.index?.threads?.[threadId]) || isRemoteThreadId(threadId);
      const parsed = remote ? parseRemoteThread(rawThread) : parseThread(rawThread, home());
      this.putThreadCache(threadId, { raw: rawThread, messages: parsed });
      this.messages = parsed;
      this.loadedThreadId = threadId;
      const tInfo = this.index?.threads?.[threadId];
      if (tInfo?.lastAt) this.markSeen(threadId, tInfo.lastAt);

      // Paint text immediately, then cache any uncached images asynchronously.
      this.notifyAsync(cx);
      this.queueImageCache(parsed, cx);
    } finally {
      if (this.loadSeq === seq) this.loadingThreadId = null;
    }
  }

  /** The scope in effect: the person's pick, else This terminal when the focused agent has peers. */
  scopeFor(peerCount) {
    return this.scope ?? defaultScope(Boolean(this.lastAgent), peerCount);
  }

  currentScope() {
    const live = liveTerminalMap(this.fgPids);
    const peers = this.lastAgent ? peersForAgent(this.index, this.lastAgent, live, shared(SEEN_KEY) ?? {}) : [];
    return this.scopeFor(peers.length);
  }

  setScope(scope, cx) {
    if (scope === this.currentScope() && this.scope !== null) return;
    this.scope = scope;
    this.openId = null;
    this.inspecting = false;
    this.selMsgId = null;
    this.showAll = false;
    this.selectedThreadId = null;
    this.hot = null;
    cx.notify();
    this.runAsync(cx, (acx) => this.reloadIndex(acx, false));
  }

  setFilter(filter, cx) {
    this.scope = SCOPE_COMPUTER;
    this.filter = filter;
    cx.notify();
  }

  toggleLocal(cx) {
    this.localOpen = !this.localOpen;
    cx.notify();
  }

  /** The My Computer list as drawn now: sections, and the rows the cursor can reach. */
  computerRows() {
    const live = liveTerminalMap(this.fgPids);
    const sections = computerSections(this.index, live, shared(SEEN_KEY) ?? {}, { filter: this.filter, focusAddress: this.lastAgent });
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
    this.openId = null;
    this.inspecting = false;
    this.selMsgId = null;
    this.selectedThreadId = null;
    this.hot = null;
    cx.notify();
  }

  selectMessage(id, cx) {
    this.selMsgId = id;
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
    cx.notify();
  }

  closeInspector(cx) {
    this.inspecting = false;
    cx.notify();
  }

  jumpTo(address, cx) {
    if (!address) return;
    this.hot = null;
    run("agent.focus", { terminal: address });
    cx.notify();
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
    } else {
      this.loadingThreadId = threadId;
      cx.spawn((acx) => this.refreshThreadFromDisk(threadId, acx));
    }
  }

  stepPeer(delta, cx) {
    if (this.currentScope() === SCOPE_COMPUTER) {
      this.moveCursor(delta, cx);
      if (this.openId && this.cursorId !== this.openId) this.openThread(this.cursorId, cx);
      return;
    }
    const live = liveTerminalMap(this.fgPids);
    const peers = this.lastAgent ? peersForAgent(this.index, this.lastAgent, live, shared(SEEN_KEY) ?? {}) : [];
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
      this.showAll = !this.showAll;
      cx.notify();
    } else if (c === "scope") {
      this.setScope(otherScope(this.currentScope()), cx);
    }
  }

  /**
   * `ui` is what this render pass drew: `{ scope, mode: "list" | "remote" | "local" | "peers", jump, cursorJump }`.
   * `activePeer` is the 1:1 peer on screen, in either scope.
   */
  onKey(e, cx, activePeer, ui) {
    const k = String(e.key || "").toLowerCase();
    const computer = ui.scope === SCOPE_COMPUTER;
    // ⌘↵ jumps to the terminal behind what is selected.
    if (e.keystroke === "cmd-enter") {
      const target = ui.mode === "list" ? ui.cursorJump : ui.jump;
      if (target) this.jumpTo(target, cx);
      cx.stop_propagation();
      return;
    }
    // Single-letter actions only on a bare key: ⌘A, ⌃⌥P and the like belong to the keymap, not to Chats.
    if (k !== "escape" && chordHeld(e.modifiers)) return;
    const done = () => cx.stop_propagation();
    if (k === "escape") {
      // Esc backs out one level at a time: inspector, open thread, then the panel.
      if (this.inspecting) this.closeInspector(cx);
      else if (computer && this.openId) this.closeThread(cx);
      else this.leavePanel();
      return done();
    }
    if (k === "s" || k === "m" || k === "tab") {
      this.setScope(otherScope(ui.scope), cx);
      return done();
    }
    if (k === "i" && (ui.mode === "remote" || ui.mode === "local" || (ui.mode === "peers" && !this.showAll)) && this.messages.length > 0) {
      this.inspecting = !this.inspecting;
      cx.notify();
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
    if (ui.mode === "remote") {
      if (!step) return;
      this.moveMessage(step, cx);
      return done();
    }
    if (k === "a" && computer) return;
    if (k === "a") {
      this.showAll = !this.showAll;
      cx.notify();
      cx.stop_propagation();
    } else if (k === "p" && activePeer && !activePeer.exited && !activePeer.external && activePeer.peerAddress !== "human") {
      run("terminal.peek", { terminal: activePeer.peerAddress });
      cx.stop_propagation();
    } else if (k === "f" && activePeer && !activePeer.exited && !activePeer.external && activePeer.peerAddress !== "human") {
      run("agent.focus", { terminal: activePeer.peerAddress });
      cx.stop_propagation();
    }
  }

  setHot(id, on, cx) {
    const next = on ? id : (this.hot === id ? null : this.hot);
    if (next === this.hot) return;
    this.hot = next;
    cx.notify();
  }

  renderPeerStrip(t, font, peers, activeThreadId) {
    const allHot = this.hot === "chats-all-toggle";
    return h_flex()
      .flex_none()
      .w_full()
      .h(36)
      .px(8)
      .gap(4)
      .items_center()
      .bg(t.chrome)
      .border_b_1()
      .border_color(t.border)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(4)
          .items_center()
          .overflow_x_hidden()
          .children(
            peers.map((p) => {
              const active = !this.showAll && p.threadId === activeThreadId;
              const dotColor = p.unread
                ? t.accent
                : p.exited
                  ? alpha(t.dim, "66")
                  : statusColor(t, p.status);
              return h_flex()
                .id(`chat-peer-${p.threadId}`)
                .h(26)
                .pl(6)
                .pr(8)
                .gap(6)
                .flex_none()
                .items_center()
                .rounded(6)
                .border_1()
                .border_color(active ? t.border : "#00000000")
                .bg(active ? t.selected : "#00000000")
                .when(!active, (el) => el.hover((s) => s.bg(t.hover)))
                .cursor_pointer()
                .role("tab")
                .accessibility_label(`Chat with ${p.peerName}`)
                .on_click((_e, cx) => {
                  this.listFocus.focus();
                  this.selectThread(p.threadId, cx);
                })
                .child(
                  div()
                    .flex_none()
                    .when(p.exited && !active, (el) => el.opacity(0.65))
                    .child(programBadge(t, font, p.peerProgram, p.peerProgramObj, 16, 4)),
                )
                .child(
                  div()
                    .max_w(132)
                    .truncate()
                    .text_size(12)
                    .when(active || p.unread, (el) => el.font_medium())
                    .text_color(active || p.unread ? t.foreground : p.exited ? t.dim : t.muted)
                    .child(p.peerName),
                )
                .child(div().size(6).flex_none().rounded(999).bg(dotColor))
                .child(
                  withMono(
                    font,
                    div()
                      .flex_none()
                      .text_size(10.5)
                      .text_color(p.unread ? t.accent : t.dim)
                      .child(String(p.count)),
                  ),
                );
            }),
          ),
      )
      .when(peers.length > 1, (el) =>
        el.child(
          h_flex()
            .id("chats-all-toggle")
            .h(24)
            .px(7)
            .gap(4)
            .flex_none()
            .items_center()
            .justify_center()
            .rounded(6)
            .border_1()
            .border_color(this.showAll ? t.border : "#00000000")
            .bg(this.showAll ? t.selected : "#00000000")
            .when(!this.showAll, (b) => b.hover((s) => s.bg(t.hover)))
            .cursor_pointer()
            .role("button")
            .accessibility_label("All chats for this agent")
            .on_hover((on, cx) => this.setHot("chats-all-toggle", on, cx))
            .on_click((_e, cx) => {
              this.hot = null;
              this.showAll = !this.showAll;
              cx.notify();
            })
            .child(svg(`${MOD}/icons/list.svg`).size(12).flex_none().text_color(this.showAll || allHot ? t.foreground : t.muted))
            .child(
              div()
                .text_size(11.5)
                .font_medium()
                .text_color(this.showAll || allHot ? t.foreground : t.muted)
                .child("All"),
            ),
        ),
      );
  }

  renderPairHeader(t, font, me, peer) {
    const canJump = !peer.exited && !peer.external && peer.peerAddress !== "human";
    const peekHot = this.hot === "chats-peek-btn";
    const focusHot = this.hot === "chats-focus-btn";
    return h_flex()
      .flex_none()
      .w_full()
      .h(36)
      .px(12)
      .gap(8)
      .items_center()
      .justify_between()
      .bg(t.background)
      .border_b_1()
      .border_color(t.border)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(6)
          .items_center()
          .child(programBadge(t, font, me.programKey, me.program, 16, 4))
          .child(div().max_w(128).truncate().text_size(12).font_medium().text_color(t.muted).child(me.name))
          .child(svg(`${MOD}/icons/arrow-left-right.svg`).size(12).flex_none().text_color(t.dim))
          .child(programBadge(t, font, peer.peerProgram, peer.peerProgramObj, 16, 4))
          .child(div().max_w(140).truncate().text_size(12).font_medium().text_color(t.foreground).child(peer.peerName)),
      )
      .child(
        h_flex()
          .flex_none()
          .gap(4)
          .items_center()
          .when(canJump, (el) =>
            el
              .child(
                h_flex()
                  .id("chats-peek-btn")
                  .h(24)
                  .px(8)
                  .gap(4)
                  .items_center()
                  .rounded(6)
                  .bg(t.surface)
                  .border_1()
                  .border_color(t.border)
                  .hover((s) => s.bg(t.hover))
                  .cursor_pointer()
                  .role("button")
                  .accessibility_label(`Peek ${peer.peerName}`)
                  .on_hover((on, cx) => this.setHot("chats-peek-btn", on, cx))
                  .on_click((_e, cx) => {
                    this.hot = null;
                    run("terminal.peek", { terminal: peer.peerAddress });
                    cx.notify();
                  })
                  .child(svg(`${MOD}/icons/eye.svg`).size(12).flex_none().text_color(peekHot ? t.foreground : t.muted))
                  .child(div().text_size(11.5).font_medium().text_color(peekHot ? t.foreground : t.muted).child("Peek")),
              )
              .child(
                h_flex()
                  .id("chats-focus-btn")
                  .h(24)
                  .px(8)
                  .items_center()
                  .rounded(6)
                  .bg(t.surface)
                  .border_1()
                  .border_color(t.border)
                  .hover((s) => s.bg(t.hover))
                  .cursor_pointer()
                  .role("button")
                  .accessibility_label(`Focus ${peer.peerName}`)
                  .on_hover((on, cx) => this.setHot("chats-focus-btn", on, cx))
                  .on_click((_e, cx) => {
                    this.hot = null;
                    run("agent.focus", { terminal: peer.peerAddress });
                    cx.notify();
                  })
                  .child(div().text_size(11.5).font_medium().text_color(focusHot ? t.foreground : t.muted).child("Focus")),
              ),
          )
          .when(!canJump, (el) =>
            el.child(
              h_flex()
                .h(20)
                .px(7)
                .flex_none()
                .items_center()
                .rounded(5)
                .bg(t.surface)
                .border_1()
                .border_color(t.border)
                .text_size(11)
                .text_color(t.dim)
                .child(peer.peerAddress === "human" ? "Direct" : peer.external ? "Bot" : "Exited"),
            ),
          ),
      );
  }

  renderAllList(t, font, peers) {
    return v_flex()
      .id("chats-all-list")
      .flex_1()
      .min_h(0)
      .w_full()
      .p(8)
      .gap(2)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll)
      .children(
        peers.map((p) => {
          const active = p.threadId === this.selectedThreadId;
          const dotColor = p.unread ? t.accent : statusColor(t, p.status);
          return v_flex()
            .id(`chats-row-${p.threadId}`)
            .w_full()
            .px(10)
            .py(8)
            .gap(4)
            .rounded(6)
            .bg(active ? t.selected : "#00000000")
            .when(!active, (el) => el.hover((s) => s.bg(t.hover)))
            .cursor_pointer()
            .role("button")
            .accessibility_label(`Open chat with ${p.peerName}`)
            .on_click((_e, cx) => this.selectThread(p.threadId, cx))
            .child(
              h_flex()
                .w_full()
                .gap(8)
                .items_center()
                .child(
                  div()
                    .flex_none()
                    .when(p.exited && !active, (el) => el.opacity(0.65))
                    .child(programBadge(t, font, p.peerProgram, p.peerProgramObj, 18, 5)),
                )
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(13)
                    .when(active || p.unread, (el) => el.font_medium())
                    .text_color(active || p.unread ? t.foreground : p.exited ? t.muted : t.foreground)
                    .child(p.peerName),
                )
                .when(p.exited || p.external, (el) =>
                  el.child(
                    h_flex()
                      .h(18)
                      .px(6)
                      .flex_none()
                      .items_center()
                      .rounded(4)
                      .bg(t.surface)
                      .border_1()
                      .border_color(t.border)
                      .text_size(10.5)
                      .text_color(t.dim)
                      .child(p.external ? "Bot" : "Exited"),
                  ),
                )
                .when(p.unread || !p.exited, (el) =>
                  el.child(div().size(6).flex_none().rounded(999).bg(dotColor)),
                )
                .child(
                  withMono(
                    font,
                    div()
                      .flex_none()
                      .text_size(11)
                      .text_color(p.unread ? t.accent : t.dim)
                      .child(String(p.count)),
                  ),
                )
                .child(withMono(font, div().flex_none().text_size(11).text_color(t.dim).child(formatClock(p.lastAt)))),
            )
            .child(
              div()
                .pl(26)
                .w_full()
                .truncate()
                .text_size(12)
                .text_color(p.unread ? t.muted : t.dim)
                .child(p.lastPreview || `${p.count} ${p.count === 1 ? "message" : "messages"}`),
            );
        }),
      );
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
      return v_flex()
        .id(attId)
        .when(topMargin > 0, (el) => el.mt(topMargin))
        .w(260)
        .max_w_full()
        .rounded(8)
        .overflow_hidden()
        .bg(t.background)
        .border_1()
        .border_color(hot ? alpha(t.foreground, "28") : t.border)
        .cursor_pointer()
        .role("button")
        .accessibility_label(`Open image ${att.name || ""}`)
        .on_hover((on, cx) => this.setHot(attId, on, cx))
        .on_click(() => {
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
                : div().text_size(11).text_color(t.dim).child(imgFailed ? "Image unavailable" : "Loading preview…"),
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
                .text_size(11)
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
                  el.child(withMono(font, div().text_size(10.5).text_color(t.dim).child(sizeLabel))),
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
    }

    return h_flex()
      .id(attId)
      .when(topMargin > 0, (el) => el.mt(topMargin))
      .min_w(180)
      .max_w_full()
      .p(7)
      .gap(8)
      .items_center()
      .rounded(8)
      .bg(t.background)
      .border_1()
      .border_color(hot ? alpha(t.foreground, "24") : t.border)
      .hover((s) => s.bg(t.hover))
      .cursor_pointer()
      .role("button")
      .accessibility_label(`Open file ${att.name || ""}`)
      .on_hover((on, cx) => this.setHot(attId, on, cx))
      .on_click(() => {
        this.openInFiles(att.path);
      })
      .child(
        h_flex()
          .size(28)
          .flex_none()
          .items_center()
          .justify_center()
          .rounded(6)
          .bg(alpha(t.foreground, "0c"))
          .child(svg(`${MOD}/icons/paperclip.svg`).size(13).text_color(hot ? t.foreground : t.muted)),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(div().truncate().text_size(12).font_medium().text_color(t.foreground).child(att.name || "attachment"))
          .when(Boolean(sizeLabel), (el) =>
            el.child(withMono(font, div().text_size(10.5).text_color(t.dim).child(sizeLabel))),
          ),
      )
      .child(
        svg(`${MOD}/icons/external-link.svg`)
          .size(11)
          .flex_none()
          .text_color(hot ? t.foreground : t.dim)
          .opacity(hot ? 0.95 : 0.45),
      );
  }

  renderMessages(t, font, me, peer, live) {
    const { visible, hiddenCount } = windowMessages(this.messages, this.msgWindow);
    const bounds = dayBounds(Date.now());
    const days = visible.map((m) => formatDayFast(m.ts, bounds));
    const items = [];
    let lastDay = "";

    if (hiddenCount > 0) {
      items.push(
        h_flex()
          .w_full()
          .py(4)
          .justify_center()
          .child(
            h_flex()
              .id("chats-load-earlier")
              .h(24)
              .px(10)
              .items_center()
              .rounded(6)
              .bg(t.surface)
              .border_1()
              .border_color(t.border)
              .hover((s) => s.bg(t.hover))
              .cursor_pointer()
              .role("button")
              .text_size(11)
              .font_medium()
              .text_color(t.muted)
              .on_click((_e, cx) => {
                this.msgWindow += DEFAULT_MSG_WINDOW;
                cx.notify();
              })
              .child(`Show ${Math.min(hiddenCount, DEFAULT_MSG_WINDOW)} earlier (${hiddenCount} hidden)`),
          ),
      );
    }

    for (let i = 0; i < visible.length; i++) {
      const m = visible[i];
      const prev = i > 0 ? visible[i - 1] : null;
      const next = i + 1 < visible.length ? visible[i + 1] : null;
      const day = days[i];
      const dayBreak = Boolean(day && day !== lastDay);
      if (dayBreak) {
        lastDay = day;
        items.push(
          h_flex()
            .w_full()
            .when(i > 0, (el) => el.mt(10))
            .my(6)
            .gap(10)
            .items_center()
            .child(div().h(1).flex_1().bg(t.border))
            .child(div().flex_none().text_size(11).font_medium().text_color(t.dim).child(day))
            .child(div().h(1).flex_1().bg(t.border)),
        );
      }

      const sameAsPrev = !dayBreak && prev && prev.from === m.from && Math.abs((m.ts || 0) - (prev.ts || 0)) < 180_000;
      const sameAsNext = next && days[i + 1] === day && next.from === m.from && Math.abs((next.ts || 0) - (m.ts || 0)) < 180_000;

      const isHuman = m.from === "human" || m.fromAddress === "human";
      const isMe = !isHuman && (m.from === peer.myId || (m.fromAddress || addressOfParticipant(m.from)) === me.address);
      const rightSide = isMe || isHuman;
      const storedSender = this.index?.agents?.[m.from] || null;
      // Use live tab name when participant matches live instance; freeze to stored name once exited.
      const senderName = isHuman
        ? "You"
        : isMe
          ? (me.name || peer.myStoredName || storedSender?.name || m.fromName)
          : (!peer.exited ? peer.peerName : (storedSender?.name || m.fromName || peer.peerName));
      const senderProgram = isHuman
        ? "human"
        : (m.fromProgram || storedSender?.program || (isMe ? (peer.myStoredProgram || me.programKey) : peer.peerProgram));
      const sameProgramAsLiveMe = isMe && normalizeProgram(senderProgram) === normalizeProgram(me.programKey);
      const senderProgramObj = isHuman
        ? null
        : isMe
          ? (sameProgramAsLiveMe ? me.program : null)
          : (!peer.exited && normalizeProgram(senderProgram) === normalizeProgram(peer.peerProgram) ? peer.peerProgramObj : null);
      const nameColor = isHuman ? t.ansi2 : isMe ? t.accent : t.muted;
      const bubbleBg = isHuman ? alpha(t.ansi2, "16") : isMe ? alpha(t.accent, "18") : t.surface;
      const bubbleBorder = isHuman ? alpha(t.ansi2, "30") : isMe ? alpha(t.accent, "32") : t.border;
      const atts = Array.isArray(m.attachments) ? m.attachments : [];
      const showText = Boolean(m.text) && !isSyntheticPutMessage(m, atts);
      const isMediaOnly = !showText && atts.length > 0 && atts.every((a) => a?.isImage);
      const isFilesOnly = !showText && atts.length > 0 && !isMediaOnly;

      const avatarId = `chat-avatar-${i}`;
      const avatarHot = this.hot === avatarId;
      const senderExited = !isMe && !isHuman && peer.exited;
      const senderBot = !isMe && !isHuman && peer.external;
      const avatarSlot = sameAsNext
        ? div().w(20).h(20).flex_none()
        : Popup.new(
            `tip-${avatarId}`,
            div()
              .id(avatarId)
              .flex_none()
              .on_hover((on, cx) => this.setHot(avatarId, on, cx))
              .child(programBadge(t, font, senderProgram, senderProgramObj, 20, 6)),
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
                  .rounded(6)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.chrome)
                  .shadow_md()
                  .child(div().text_size(11.5).font_medium().text_color(t.foreground).child(senderName))
                  .when(senderExited || senderBot, (el) =>
                    el.child(div().text_size(10.5).text_color(t.dim).child(senderBot ? "Bot" : "Exited")),
                  ),
              ),
            );

      const clockText = formatClock(m.ts);
      const metaRow = !sameAsPrev && clockText
        ? h_flex()
            .max_w_full()
            .px(2)
            .items_center()
            .when(rightSide, (el) => el.justify_end())
            .child(withMono(font, div().flex_none().text_size(10.5).text_color(t.dim).child(clockText)))
        : null;

      const bubble = v_flex()
        .max_w_full()
        .when(isMediaOnly, (el) => el.p(4))
        .when(isFilesOnly, (el) => el.p(5))
        .when(!isMediaOnly && !isFilesOnly, (el) => el.px(12).py(8))
        .rounded(12)
        .when(rightSide && sameAsPrev, (el) => el.rounded_tr(4))
        .when(rightSide && sameAsNext, (el) => el.rounded_br(4))
        .when(rightSide && !sameAsNext, (el) => el.rounded_br(5))
        .when(!rightSide && sameAsPrev, (el) => el.rounded_tl(4))
        .when(!rightSide && sameAsNext, (el) => el.rounded_bl(4))
        .when(!rightSide && !sameAsNext, (el) => el.rounded_bl(5))
        .bg(bubbleBg)
        .border_1()
        .border_color(bubbleBorder)
        .when(showText, (el) =>
          el.child(
            div()
              .whitespace_normal()
              .text_size(12.5)
              .line_height("18px")
              .text_color(t.foreground)
              .child(m.text),
          ),
        )
        .children(
          atts
            .map((att, j) => this.renderAttachment(t, font, att, `${i}-${j}`, { compact: !showText, first: j === 0 }))
            .filter(Boolean),
        );

      const bubbleCol = v_flex()
        .min_w(0)
        .max_w("82%")
        .gap(3)
        .when(rightSide, (el) => el.items_end())
        .when(!rightSide, (el) => el.items_start())
        .when(Boolean(metaRow), (el) => el.child(metaRow))
        .child(bubble);

      items.push(
        h_flex()
          .w_full()
          .when(!sameAsPrev && i > 0 && !dayBreak, (el) => el.mt(10))
          .when(sameAsPrev, (el) => el.mt(2))
          .when(rightSide, (el) => el.justify_end())
          .when(!rightSide, (el) => el.justify_start())
          .gap(8)
          .items_end()
          .when(!rightSide, (el) => el.child(avatarSlot).child(bubbleCol))
          .when(rightSide, (el) => el.child(bubbleCol).child(avatarSlot)),
      );
    }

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
        : "Focus an agent to see its agent chats";
    const helper = isShell
      ? "Chats belong to each agent session. Switch to a live peer to inspect archived history."
      : meName
        ? `Messages between ${meName} and other agents through hc send appear here.`
        : "Messages sent or received through hc send appear here as 1:1 threads.";
    return v_flex()
      .flex_1()
      .w_full()
      .px(24)
      .gap(6)
      .items_center()
      .justify_center()
      .child(
        h_flex()
          .size(36)
          .mb(4)
          .flex_none()
          .items_center()
          .justify_center()
          .rounded(8)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .child(svg(`${MOD}/icons/message-square.svg`).size(16).text_color(t.muted)),
      )
      .child(div().text_size(13).font_medium().text_color(t.foreground).child(title))
      .child(
        div()
          .max_w(256)
          .text_center()
          .whitespace_normal()
          .text_size(12)
          .line_height("17px")
          .text_color(t.muted)
          .child(helper),
      );
  }

  render(cx) {
    const t = theme();
    const font = settings()?.font_family ?? "JetBrains Mono";
    const overlay = Boolean(props()?.overlay);

    if (!checking()) {
      const changed = this.applyFocusAndJump();
      if (changed && !this.lastRawIdx && !this.reloadingIdx) {
        cx.spawn((cx) => this.reloadIndex(cx, false));
      }
    }

    const live = checking() ? new Map() : liveTerminalMap(this.fgPids);
    const seen = checking() ? {} : (shared(SEEN_KEY) ?? {});
    const myLive = this.lastAgent ? live.get(this.lastAgent) : null;
    if (!checking() && this.lastAgent && myLive?.isAgent) {
      this.probeFgPid(this.lastAgent, cx, false);
    }

    const me = this.lastAgent
      ? {
          address: this.lastAgent,
          isShell: Boolean(myLive?.isShell || (myLive && !myLive.isAgent)),
          name: myLive?.title || myLive?.name || this.lastAgent,
          programKey: myLive?.programKey || null,
          program: myLive?.program || null,
        }
      : null;

    const peers = me ? peersForAgent(this.index, me.address, live, seen) : [];
    const scope = this.scopeFor(peers.length);
    const computer = scope === SCOPE_COMPUTER;

    // My Computer: the list, or the thread opened from it.
    let sections = null;
    let openRow = null;
    let openThread = null;
    let cursorJump = null;
    if (computer) {
      sections = computerSections(this.index, live, seen, { filter: this.filter, focusAddress: this.lastAgent });
      const flat = flattenSections(sections, this.localOpen);
      if (!flat.some((r) => r.threadId === this.cursorId)) this.cursorId = flat[0]?.threadId ?? null;
      const cursorRow = flat.find((r) => r.threadId === this.cursorId) || null;
      const cursorAddr = cursorRow ? (cursorRow.kind === "local" ? (cursorRow.external ? cursorRow.me.address : cursorRow.peer.peerAddress) : (cursorRow.wake?.address || cursorRow.via)) : null;
      cursorJump = cursorAddr && live.has(cursorAddr) ? cursorAddr : null;
      if (this.openId) {
        openThread = this.index?.threads?.[this.openId] || null;
        openRow = isRemoteThread(openThread)
          ? remoteRow(openThread, seen)
          : (localRows(this.index, live, seen, { focusAddress: this.lastAgent }).find((r) => r.threadId === this.openId) || null);
        // The thread is gone (index rewritten, or its last live side exited): fall back to the list.
        if (!openRow && this.lastRawIdx) this.openId = null;
      }
    }
    const remoteOpen = Boolean(openRow && openRow.kind !== "local");
    const localOpen = Boolean(openRow && openRow.kind === "local");

    const activePeer = computer
      ? (localOpen ? openRow.peer : null)
      : (peers.find((p) => p.threadId === this.selectedThreadId) ||
        (this.jumpPeerAddress ? peers.find((p) => p.peerAddress === this.jumpPeerAddress) : null) ||
        peers[0] ||
        null);
    if (!checking() && activePeer && !activePeer.exited && !activePeer.external && activePeer.peerAddress !== "human") {
      this.probeFgPid(activePeer.peerAddress, cx, false);
    }

    const shownThreadId = computer ? (openRow ? this.openId : null) : (activePeer?.threadId ?? null);
    this.ensureLoaded(shownThreadId, cx);
    const loaded = Boolean(shownThreadId) && this.loadedThreadId === shownThreadId;
    const messages = loaded ? this.messages : [];

    const jumpAddr = remoteOpen ? threadJumpAddress(openThread, messages) : null;
    const jump = jumpAddr ? { address: jumpAddr, live: live.has(jumpAddr) } : null;
    const mode = !computer ? "peers" : remoteOpen ? "remote" : localOpen ? "local" : "list";
    const ui = { scope, mode, jump: jump?.live ? jump.address : null, cursorJump };

    if (this.inspecting && (messages.length === 0 || mode === "list" || (mode === "peers" && this.showAll))) this.inspecting = false;
    const inspected = this.inspecting
      ? (messages.find((m) => m.id === this.selMsgId) || messages[messages.length - 1])
      : null;
    const inspectedThread = inspected ? (this.index?.threads?.[shownThreadId] || null) : null;

    if (remoteOpen && this.pendingScrollEnd && messages.length > 0) {
      // Open a transcript at its newest message. Day rules and the "earlier" button sit before it, so aim past the end.
      this.pendingScrollEnd = false;
      this.scroll.scroll_to_item(messages.length + 64);
    }

    let hints;
    let note = null;
    if (inspected) hints = [["i", "close"], ["esc", "back"]];
    else if (mode === "list") hints = [["↑↓", "move"], ["↵", "open"], ["f", "filter"], ["s", "scope"]];
    else if (mode === "remote") {
      note = "Read-only";
      hints = [["↑↓", "select"], ["i", "inspect"], ...(jump?.live ? [["⌘↵", jump.address]] : []), ["esc", "back"]];
    } else if (mode === "local") hints = [...(activePeer && !activePeer.exited && !activePeer.external ? [["p", "peek"], ["f", "focus"]] : []), ["i", "inspect"], ["esc", "back"]];
    else hints = [...(peers.length > 0 ? [["p", "peek"], ["f", "focus"]] : []), ...(peers.length > 1 ? [["a", "all"]] : []), ["s", "scope"], ["esc", "terminal"]];

    return v_flex()
      .id("chats-root")
      .size_full()
      .bg(t.background)
      .key_context("chats")
      .track_focus(this.listFocus)
      .on_mouse_down("left", () => this.listFocus.focus())
      .on_key_down((e, cx) => this.onKey(e, cx, activePeer, ui))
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
            .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Agent Chat"))
            .child(
              h_flex()
                .id("chats-overlay-close")
                .size(24)
                .items_center()
                .justify_center()
                .rounded(6)
                .hover((s) => s.bg(t.hover))
                .cursor_pointer()
                .on_click(() => closeOverlay(props().overlay))
                .child(svg(`${MOD}/icons/x.svg`).size(14).text_color(t.muted)),
            ),
        ),
      )
      .child(U.scopeBar(this, t, font, KIT, scope, me && !me.isShell ? me.name : null))
      // This terminal: today's 1:1 view, unchanged.
      .when(!computer && Boolean(me && peers.length > 0), (el) =>
        el
          .child(this.renderPeerStrip(t, font, peers, activePeer?.threadId))
          .when(this.showAll, (inner) => inner.child(this.renderAllList(t, font, peers)))
          .when(!this.showAll && Boolean(activePeer) && !inspected, (inner) =>
            inner
              .child(this.renderPairHeader(t, font, me, activePeer))
              .child(this.renderMessages(t, font, me, activePeer, live)),
          )
          .when(!this.showAll && Boolean(inspected), (inner) => inner.child(U.inspector(this, t, font, KIT, inspected, inspectedThread, live))),
      )
      .when(!computer && (!me || peers.length === 0), (el) => el.child(this.renderEmpty(t, me?.isShell ? null : (me?.name || null), Boolean(me?.isShell))))
      // My Computer.
      .when(mode === "list", (el) => {
        const any = sections.channels.length + sections.remote.length + sections.local.length > 0;
        return el
          .child(U.filterBar(this, t, font, KIT, sections))
          .child(any ? U.computerList(this, t, font, KIT, sections, this.localOpen) : U.computerEmpty(t, KIT, this.filter));
      })
      .when(remoteOpen, (el) =>
        el
          .child(U.remoteHeader(this, t, font, KIT, openRow, openThread, jump))
          .child(inspected ? U.inspector(this, t, font, KIT, inspected, inspectedThread, live) : U.remoteStream(this, t, font, KIT, openThread, messages, live)),
      )
      .when(localOpen, (el) =>
        el
          .child(U.localBackBar(this, t, font, KIT, openRow))
          .when(!inspected, (inner) =>
            inner
              .child(this.renderPairHeader(t, font, openRow.me, openRow.peer))
              .child(this.renderMessages(t, font, openRow.me, openRow.peer, live)),
          )
          .when(Boolean(inspected), (inner) => inner.child(U.inspector(this, t, font, KIT, inspected, inspectedThread, live))),
      )
      .child(U.footer(t, font, KIT, hints, note));
  }
}
