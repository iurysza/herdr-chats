// Herdr Chats: fast, read-only viewer for agent conversations, in Nexus's right panel.
// Two scopes: "This agent" (the focused agent's 1:1 hc threads) and "My Computer" (everything
// that crossed or stayed inside this Mac: TalkTo channels and DMs, bot threads, live local pairs).
// Reads ~/.local/state/herdr-chats/ (written by the hc PATH shim and the passive TalkTo logger).
import { View } from "gpui-kit";
import { ScrollHandle } from "gpui-base";
import {
  appHome,
  checking,
  home,
  nextCommand,
  props,
  run,
  shared,
  window as appWindow,
} from "herdr";
import { slotInFront, watchPanelFocus } from "./panel-focus.js";
import { focusStop, onStop, stopsEnd, stopsInit, topUpStops } from "./focus.js";
import { uiSurface } from "./ui-surface.js";
import {
  DEFAULT_MSG_WINDOW,
  SCOPE_COMPUTER,
  SEEN_KEY,
  annotateMessageBursts,
  chordHeld,
  computerSections,
  dayBounds,
  defaultScope,
  flattenPeerSections,
  flattenSections,
  liveFingerprint,
  localRows,
  otherScope,
  parseIndex,
  peerSections,
  peersForAgent,
  seenFingerprint,
  windowMessages,
} from "./model.js";
import {
  IMAGE_CACHE,
  MAX_CACHED_THREADS,
  STORE_REL,
  liveTerminalMap,
  sh,
} from "./main-kit.js";
import {
  ensureLoaded,
  probeFgPid,
  queueImageCache,
  readIndexText,
  readThreadEntry,
  refreshThreadFromDisk,
  reloadIndex,
  reloadIndexOnce,
  selectThread,
  startFolderWatcher,
} from "./main-store.js";
import {
  applyFocusAndJump,
  backToPeerList,
  closeThread,
  leavePanel,
  markSeen,
  moveCursor,
  moveMessage,
  onCommand,
  openInFiles,
  openThread,
  setScope,
  shownView,
  syncFocusTarget,
  toggleLocal,
  uiRead,
  waitingJump,
} from "./main-nav.js";
import {
  renderAllList,
  renderAttachment,
  renderEmpty,
  renderMessages,
  renderPeerRow,
} from "./main-view.js";
import { renderChatsRoot } from "./main-render.js";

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
    this.loadedOnce = false;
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
    const ui = uiSurface({ mod: "nexus-chats", read: () => this.uiRead() });
    cx.spawn(async (acx) => {
      this.asyncCx = acx;

      while (!this.closed) {
        const c = await nextCommand();

        if (this.closed) return;

        if (ui(c, acx)) continue;
        this.onCommand(c, acx);
      }
    });

    startFolderWatcher(this, cx);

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

  /** The My Computer sections, recomputed only when their inputs change (and once a minute for bot recency). */
  currentSections(snap = null) {
    const { live, key: liveKey } = snap?.live ?? this.liveSnapshot();
    const { seen, key: seenKey } = snap?.seen ?? this.seenSnapshot();
    const minute = Math.floor(Date.now() / 60_000);

    return this.memoize("sections", `${this.indexGen}|${this.lastAgent}|${liveKey}|${seenKey}|${minute}`, () =>
      computerSections(this.index, live, seen, { focusAddress: this.lastAgent }));
  }

  openInFiles(absPath) { return openInFiles(absPath); }
  queueImageCache(messages, cx) { return queueImageCache(this, messages, cx); }
  readThreadEntry(threadId, prev, remote) { return readThreadEntry(this, threadId, prev, remote); }
  probeFgPid(address, cx, force = false) { return probeFgPid(this, address, cx, force); }
  reloadIndex(cx, forceThreadRefresh = false) { return reloadIndex(this, cx, forceThreadRefresh); }
  readIndexText() { return readIndexText(this); }
  reloadIndexOnce(cx, forceThreadRefresh) { return reloadIndexOnce(this, cx, forceThreadRefresh); }
  selectThread(threadId, cx) { return selectThread(this, threadId, cx); }
  refreshThreadFromDisk(threadId, cx) { return refreshThreadFromDisk(this, threadId, cx); }
  ensureLoaded(threadId, cx) { return ensureLoaded(this, threadId, cx); }
  waitingJump() { return waitingJump(this); }
  applyFocusAndJump() { return applyFocusAndJump(this); }
  markSeen(threadId, lastAt) { return markSeen(this, threadId, lastAt); }
  scopeFor(peerCount) { return this.scope ?? defaultScope(Boolean(this.lastAgent), peerCount); }
  currentScope() { return this.scopeFor(this.currentPeers().length); }
  setScope(scope, cx) { return setScope(this, scope, cx); }
  focusStop(id, cx) { return focusStop(this, id, cx); }
  onStop() { return onStop(this); }
  toggleLocal(cx) { return toggleLocal(this, cx); }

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

  computerRows() {
    const sections = this.currentSections();

    return { sections, flat: flattenSections(sections, this.localOpen) };
  }

  moveCursor(delta, cx) { return moveCursor(this, delta, cx); }
  openThread(threadId, cx) { return openThread(this, threadId, cx); }
  closeThread(cx) { return closeThread(this, cx); }
  backToPeerList(cx) { return backToPeerList(this, cx); }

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
      if (!this.focusStop("chats-hdr-inspect", cx)) this.listFocus.focus();
    }

    cx.notify();
  }

  moveMessage(delta, cx) { return moveMessage(this, delta, cx); }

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

  shownView(snap) { return shownView(this, snap); }
  uiRead() { return uiRead(this); }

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

  leavePanel() { return leavePanel(this); }
  onCommand(c, cx) { return onCommand(this, c, cx); }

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
      if (this.inspecting) this.toggleInspector(cx);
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

  syncFocusTarget(id) { return syncFocusTarget(this, id); }

  setHot(id, on, cx) {
    const next = on ? id : (this.hot === id ? null : this.hot);

    if (next === this.hot) return;
    this.hot = next;
    cx.notify();
  }

  renderPeerRow(t, font, p, now) { return renderPeerRow(this, t, font, p, now); }
  renderAllList(t, font, peers) { return renderAllList(this, t, font, peers); }
  renderAttachment(t, font, att, key, opts) { return renderAttachment(this, t, font, att, key, opts); }
  renderMessages(t, font, me, peer) { return renderMessages(this, t, font, me, peer); }
  renderEmpty(t, meName, isShell = false) { return renderEmpty(t, meName, isShell); }

  render(cx) {
    return renderChatsRoot(this, cx);
  }
}
