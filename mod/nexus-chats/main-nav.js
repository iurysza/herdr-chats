// Navigation, scope/selection state transitions, commands, and herdr-ctl read surface for Chats.
import {
  agents,
  closeOverlay,
  focused,
  props,
  run,
  setShared,
  shared,
  spaces,
} from "herdr";
import { askPanelFocus } from "./panel-focus.js";
import {
  DEFAULT_MSG_WINDOW,
  JUMP_KEY,
  SCOPE_COMPUTER,
  SEEN_KEY,
  defaultPeerLanding,
  flattenSections,
  isRemoteThread,
  isRemoteThreadId,
  otherScope,
  remoteRow,
  threadElements,
} from "./model.js";

export function openInFiles(absPath) {
  if (!absPath) return;

  if (props()?.overlay) closeOverlay(props().overlay);
  run("layout.select", { stack: "panel-body", child: "files" });
  run("layout.show", { id: "panel" });
  run(`nexus-files.open:${absPath}`, {});

  if (!props()?.overlay) askPanelFocus("files");
}

/** A jump asked for and not yet followed, or null. */
export function waitingJump(view) {
  const jump = shared(JUMP_KEY);

  return jump && Number(jump.n) > view.lastJumpN && Date.now() - Number(jump.at || 0) < 10_000 ? jump : null;
}

export function applyFocusAndJump(view) {
  const jump = waitingJump(view);

  if (jump) {
    view.lastJumpN = Number(jump.n);

    if (jump.agent) view.lastAgent = jump.agent;

    if (jump.threadId) {
      view.selectedThreadId = jump.threadId;
      view.jumpPeerAddress = jump.peer || null;
      view.showAll = false;
      view.msgWindow = DEFAULT_MSG_WINDOW;
      view.inspecting = false;
      view.selMsgId = null;
      // A remote thread only exists machine-wide; a local one opens beside its terminal as before.
      const remote = isRemoteThread(view.index?.threads?.[jump.threadId]) || isRemoteThreadId(jump.threadId);
      view.scope = remote ? SCOPE_COMPUTER : null;
      view.openId = remote ? jump.threadId : null;

      if (remote) { view.cursorId = jump.threadId; view.pendingScrollEnd = true; }
    }

    return true;
  }

  const f = focused();

  if (f?.terminal) {
    const changed = view.lastAgent !== f.terminal;
    view.lastAgent = f.terminal;
    view.lastPane = f.pane;

    if (changed) {
      view.jumpPeerAddress = null;
      view.selectedThreadId = null;
      view.showAll = null;
      view.foldedPeers.add("closed");
      view.peerCursorId = null;
      view.inspecting = false;
      view.selMsgId = null;
      view.expandedMsgs.clear();
      view.msgWindow = DEFAULT_MSG_WINDOW;
    }

    return changed;
  }

  return false;
}

export function markSeen(view, threadId, lastAt) {
  if (!threadId || !lastAt || !view.isPanelVisible()) return;
  const prev = shared(SEEN_KEY);
  const map = prev && typeof prev === "object" ? { ...prev } : {};

  if ((Number(map[threadId]) || 0) >= lastAt) return;
  map[threadId] = lastAt;
  setShared(SEEN_KEY, map);
}

export function setScope(view, scope, cx) {
  if (scope === view.currentScope() && view.scope !== null) return;
  view.scope = scope;
  view.openId = null;
  view.inspecting = false;
  view.selMsgId = null;
  view.showAll = null;
  view.foldedPeers.add("closed");
  view.selectedThreadId = null;
  view.hot = null;
  view.expandedMsgs.clear();

  if (view.kbFocus && view.onStop() !== `chats-scope-${scope}`) view.listFocus.focus();
  cx.notify();
  view.runAsync(cx, (acx) => view.reloadIndex(acx, false));
}

export function toggleLocal(view, cx) {
  view.localOpen = !view.localOpen;

  if (!view.localOpen && view.kbFocus) {
    const cur = view.onStop?.();

    if (cur && cur.startsWith("chats-urow-")) {
      const threadId = cur.slice("chats-urow-".length);

      if (view.currentSections().local.some((r) => r.threadId === threadId)) {
        view.focusStop?.("chats-section-local", cx);
      }
    }
  }

  cx.notify();
}

export function moveCursor(view, delta, cx) {
  const { flat } = view.computerRows();

  if (!flat.length) return;
  const at = flat.findIndex((r) => r.threadId === view.cursorId);
  const next = flat[Math.min(flat.length - 1, Math.max(0, (at < 0 ? 0 : at) + delta))];
  view.cursorId = next.threadId;
  const child = view.listRowIndex.get(next.threadId);

  if (child !== undefined) view.listScroll.scroll_to_item(child);
  view.focusStop?.(`chats-urow-${next.threadId}`, cx);
  cx.notify();
}

export function openThread(view, threadId, cx) {
  if (!threadId) return;
  view.scope = SCOPE_COMPUTER;
  view.openId = threadId;
  view.cursorId = threadId;
  view.inspecting = false;
  view.selMsgId = null;
  view.pendingScrollEnd = true;
  view.selectThread(threadId, cx);
}

export function closeThread(view, cx) {
  const returnId = view.openId || view.cursorId;
  view.openId = null;
  view.inspecting = false;
  view.selMsgId = null;
  view.selectedThreadId = null;
  view.hot = null;
  view.expandedMsgs.clear();

  if (view.kbFocus) {
    if (!returnId || !view.focusStop(`chats-urow-${returnId}`, cx)) view.listFocus.focus();
  }

  cx.notify();
}

export function backToPeerList(view, cx) {
  const returnId = view.selectedThreadId || view.peerCursorId;
  view.showAll = true;
  view.selectedThreadId = null;
  view.inspecting = false;
  view.selMsgId = null;
  view.expandedMsgs.clear();

  if (view.kbFocus) {
    if (!returnId || !view.focusStop(`chats-row-${returnId}`, cx)) view.listFocus.focus();
  }

  cx.notify();
}

export function moveMessage(view, delta, cx) {
  const ids = view.visibleMsgIds;

  if (!ids.length) return;
  const at = view.selMsgId ? ids.indexOf(view.selMsgId) : ids.length - 1;
  const next = ids[Math.min(ids.length - 1, Math.max(0, (at < 0 ? ids.length - 1 : at) + delta))];
  view.selMsgId = next;
  const child = view.msgRowIndex.get(next);

  if (child !== undefined) view.scroll.scroll_to_item(child);
  view.focusStop?.(`chats-msg-${next}`, cx);
  cx.notify();
}

export function leavePanel(view) {
  if (props()?.overlay) {
    closeOverlay(props().overlay);

    return;
  }

  if (view.lastPane) run("pane.focus", { pane: view.lastPane });
  else run("nexus-tabs.panel-leave", {});
}

export function onCommand(view, c, cx) {
  if (c === "focus") {
    view.kbFocus = true;
    view.listFocus.focus();
    cx.notify();
  } else if (c === "refresh") {
    view.failedImages.clear();
    view.reloadIndex(cx, true);
  } else if (c === "next") {
    view.stepPeer(1, cx);
  } else if (c === "prev") {
    view.stepPeer(-1, cx);
  } else if (c === "all") {
    if (view.currentScope() === SCOPE_COMPUTER) return;
    const peers = view.currentPeers();
    const showList = view.showAll !== null ? view.showAll : defaultPeerLanding(peers).showList;

    if (showList) {
      const pick = peers.find((p) => p.threadId === view.peerCursorId) || view.visiblePeers(peers)[0] || peers[0];

      if (pick) view.selectThread(pick.threadId, cx);
    } else {
      view.backToPeerList(cx);
    }
  } else if (c === "scope") {
    view.setScope(otherScope(view.currentScope()), cx);
  }
}

/** Keep list/message cursors and scroll position aligned with whichever stop Tab landed on. */
export function syncFocusTarget(view, id) {
  if (id.startsWith("chats-row-")) {
    const threadId = id.slice("chats-row-".length);
    view.peerCursorId = threadId;
    const child = view.peerRowIndex.get(threadId);

    if (child !== undefined) view.scroll.scroll_to_item(child);
  } else if (id.startsWith("chats-urow-")) {
    const threadId = id.slice("chats-urow-".length);
    view.cursorId = threadId;
    const child = view.listRowIndex.get(threadId);

    if (child !== undefined) view.listScroll.scroll_to_item(child);
  } else if (id.startsWith("chats-msg-")) {
    const msgId = id.slice("chats-msg-".length);
    view.selMsgId = msgId;
    const child = view.msgRowIndex.get(msgId);

    if (child !== undefined) view.scroll.scroll_to_item(child);
  } else {
    const child = view.stopScrollIndex.get(id);

    if (child !== undefined) {
      const handle = view.openId || view.selectedThreadId ? view.scroll : (view.currentScope() === SCOPE_COMPUTER ? view.listScroll : view.scroll);
      handle.scroll_to_item(child);
    }
  }
}

/** What the state puts on screen: the scope, the list or the thread open in it. Changes nothing, so herdr-ctl reads what render draws. */
export function shownView(view, snap) {
  const live = snap.live.live, seen = snap.seen.seen;
  const peers = view.lastAgent ? view.currentPeers(snap) : [];
  const scope = view.scopeFor(peers.length);
  const computer = scope === SCOPE_COMPUTER;
  const sections = computer ? view.currentSections(snap) : null;
  const openThread = computer && view.openId ? view.index?.threads?.[view.openId] || null : null;

  const openRow = !computer || !view.openId ? null : isRemoteThread(openThread)
    ? remoteRow(openThread, seen)
    : (view.currentLocalRows(snap).find((r) => r.threadId === view.openId) || null);

  const peerLanding = defaultPeerLanding(peers);
  const wantsList = view.showAll !== null ? view.showAll : peerLanding.showList;

  const pickedPeer = computer || wantsList
    ? null
    : (peers.find((p) => p.threadId === view.selectedThreadId) ||
      (view.jumpPeerAddress ? peers.find((p) => p.peerAddress === view.jumpPeerAddress) : null) ||
      (peerLanding.threadId ? peers.find((p) => p.threadId === peerLanding.threadId) : null) ||
      null);

  // A link can name a thread of an earlier agent in this terminal: with no such peer, show the list.
  const showPeerList = !computer && peers.length > 0 && !pickedPeer;
  const activePeer = computer ? (openRow?.kind === "local" ? openRow.peer : null) : pickedPeer;
  const shownThreadId = computer ? (openRow ? view.openId : null) : (activePeer?.threadId ?? null);

  return { live, seen, peers, scope, computer, sections, openThread, openRow, showPeerList, activePeer, shownThreadId };
}

/** The threads for herdr-ctl (ui-surface.js): ids, addresses and which one is open. Never a message, a preview or a name taken from one. */
export function uiRead(view) {
  const v = shownView(view, { live: view.liveSnapshot(), seen: view.seenSnapshot() });
  const id = v.shownThreadId, at = focused()?.terminal;

  // Not settled: a jump or a focus change the next draw follows, or a thread whose file hasn't been read.
  const pending = Boolean(waitingJump(view) || (at && at !== view.lastAgent) || (view.reloadingIdx && !view.lastRawIdx) ||
    (id && (view.loadedThreadId !== id || (view.refreshing.has(id) && !view.threadCache.has(id)))));

  const rows = v.computer ? flattenSections(v.sections, view.localOpen) : view.visiblePeers(v.peers);
  const space = spaces().find((s) => s.active)?.id, here = agents().filter((a) => a.space === space).map((a) => a.address);
  const { elements, outside, openOutside } = threadElements({ threads: view.index.threads, ids: rows.map((r) => r.threadId), openId: id, here, live: v.live });
  const open = openOutside ? "the open thread is outside this project" : id ? "a thread is open" : "no thread is open";

  return { pending, elements, info: [v.computer ? "My Computer" : "This agent", open, outside ? `${outside} outside this project, not listed` : ""].filter(Boolean).join(" · ") };
}
