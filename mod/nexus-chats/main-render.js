// Root view assembly for Chats.render(cx).
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  checking,
  closeOverlay,
  props,
  run,
  settings,
  theme,
} from "herdr";
import { beginStops, reclaimStops, stop } from "./focus.js";
import * as U from "./unified.js";
import {
  SCOPE_COMPUTER,
  SCOPE_TERMINAL,
  flattenSections,
  threadHeaderMeta,
  threadJumpAddress,
} from "./model.js";
import { button } from "./ui/button.js";
import { RADIUS, TEXT } from "./ui/tokens.js";
import { KIT, MOD } from "./main-kit.js";

export function renderChatsRoot(view, cx) {
  const t = theme();
  const font = settings()?.font_family ?? "JetBrains Mono";
  const overlay = Boolean(props()?.overlay);
  view.stopScrollIndex = new Map();
  beginStops(view);

  if (view.panelFocused != null && view.panelFocused !== view.lastPanelFocused) {
    view.lastPanelFocused = view.panelFocused;
    view.kbFocus = true;
  }

  if (!checking()) {
    const changed = view.applyFocusAndJump();

    if (changed && !view.lastRawIdx && !view.reloadingIdx) {
      cx.spawn((acx) => view.reloadIndex(acx, false));
    }
  }

  const snap = checking()
    ? { live: { live: new Map(), key: "" }, seen: { seen: {}, key: "" } }
    : { live: view.liveSnapshot(), seen: view.seenSnapshot() };

  const shown = view.shownView(snap);
  const { live, scope, computer, sections, openThread, showPeerList, activePeer, shownThreadId } = shown;
  const myLive = view.lastAgent ? live.get(view.lastAgent) : null;

  if (!checking() && view.lastAgent && myLive?.isAgent) {
    view.probeFgPid(view.lastAgent, cx, false);
  }

  const me = view.lastAgent
    ? {
        address: view.lastAgent,
        isShell: Boolean(myLive?.isShell || (myLive && !myLive.isAgent)),
        live: Boolean(myLive && !myLive.isShell && myLive.isAgent),
        name: myLive?.title || myLive?.name || view.lastAgent,
        programKey: myLive?.programKey || null,
        program: myLive?.program || null,
      }
    : null;

  const { peers, openRow } = shown;

  // My Computer: the list, or the thread opened from it.
  let cursorJump = null;

  if (computer) {
    const flat = flattenSections(sections, view.localOpen);

    if (!flat.some((r) => r.threadId === view.cursorId)) view.cursorId = flat[0]?.threadId ?? null;
    const cursorRow = flat.find((r) => r.threadId === view.cursorId) || null;

    const cursorAddr = cursorRow
      ? (cursorRow.kind === "local"
        ? (cursorRow.external || cursorRow.peer?.exited ? null : cursorRow.peer?.peerAddress || null)
        : (cursorRow.wake?.address || cursorRow.via))
      : null;

    cursorJump = cursorAddr && live.has(cursorAddr) ? cursorAddr : null;

    // The thread is gone (index rewritten, or its last live side exited): fall back to the list.
    if (view.openId && !openRow && view.lastRawIdx) view.openId = null;
  }

  const remoteOpen = Boolean(openRow && openRow.kind !== "local");
  const localOpen = Boolean(openRow && openRow.kind === "local");

  if (!computer && showPeerList) {
    const flatPeers = view.visiblePeers(peers);

    if (!flatPeers.some((p) => p.threadId === view.peerCursorId)) view.peerCursorId = flatPeers[0]?.threadId ?? null;
    const cursorPeer = flatPeers.find((p) => p.threadId === view.peerCursorId) || null;
    cursorJump = cursorPeer && !cursorPeer.exited && !cursorPeer.external && live.has(cursorPeer.peerAddress)
      ? cursorPeer.peerAddress
      : null;
  }

  if (!checking() && activePeer && !activePeer.exited && !activePeer.external && activePeer.peerAddress !== "human") {
    view.probeFgPid(activePeer.peerAddress, cx, false);
  }

  view.ensureLoaded(shownThreadId, cx);
  const loaded = Boolean(shownThreadId) && view.loadedThreadId === shownThreadId;
  const messages = loaded ? view.messages : [];
  const initialLoading = !checking() && !view.loadedOnce && !shownThreadId;
  const loadingThread = !checking() && Boolean(shownThreadId) && view.loadingThreadId === shownThreadId && messages.length === 0;
  const effectiveScope = initialLoading ? (view.scope ?? (me && !me.isShell ? SCOPE_TERMINAL : SCOPE_COMPUTER)) : scope;

  const jumpAddr = remoteOpen ? threadJumpAddress(openThread, messages) : null;
  const jump = jumpAddr ? { address: jumpAddr, live: live.has(jumpAddr) } : null;
  const mode = !computer ? "peers" : remoteOpen ? "remote" : localOpen ? "local" : "list";
  const inThread = remoteOpen || localOpen || (mode === "peers" && Boolean(me && activePeer) && !showPeerList);
  const canBackToPeerList = mode === "peers" && (peers.length > 1 || Boolean(activePeer?.exited));

  const headerMeta = inThread
    ? threadHeaderMeta({
        mode: remoteOpen ? "remote" : mode,
        row: openRow,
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

  if (view.inspecting && (messages.length === 0 || mode === "list" || (mode === "peers" && showPeerList))) view.inspecting = false;

  const inspected = view.inspecting
    ? (messages.find((m) => m.id === view.selMsgId) || messages[messages.length - 1])
    : null;

  const inspectedThread = inspected ? (view.index?.threads?.[shownThreadId] || null) : null;

  if (inThread && view.pendingScrollEnd && messages.length > 0) {
    // Open a transcript at its newest message. Day rules and the "earlier" button sit before it, so aim past the end.
    view.pendingScrollEnd = false;
    view.scroll.scroll_to_item(messages.length + 64);
  }

  const tree = v_flex()
    .id("chats-root")
    .size_full()
    .bg(t.background)
    .key_context("chats")
    .track_focus(view.listFocus)
    .on_mouse_down("left", (_e, mcx) => {
      view.kbFocus = false;
      view.listFocus.focus();
      mcx.notify();
    })
    .on_key_down((e, kcx) => view.onKey(e, kcx, activePeer, ui))
    .on_key_up((e, kcx) => view.onKeyUp(e, kcx))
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
              view,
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
      el.child(U.scopeBar(view, t, KIT, effectiveScope)),
    )
    .when(initialLoading, (el) =>
      el.child(U.listSkeleton(t, KIT)),
    )
    // This agent: peer list (Active + collapsible Exited) or unified single-header thread view.
    .when(!initialLoading && !computer && Boolean(me && peers.length > 0) && showPeerList, (el) =>
      el.child(view.renderAllList(t, font, peers)),
    )
    .when(!initialLoading && !computer && Boolean(me && activePeer) && !showPeerList, (el) =>
      el
        .child(
          U.threadHeader(view, t, font, KIT, {
            mode: "peers",
            me,
            peer: activePeer,
            live,
            hasMessages: messages.length > 0,
            onBack: (bcx) => {
              if (canBackToPeerList) {
                view.backToPeerList(bcx);
              } else {
                view.setScope(SCOPE_COMPUTER, bcx);
              }
            },
            onPeek: (pcx) => {
              run("terminal.peek", { terminal: activePeer.peerAddress });
              pcx.notify();
            },
          }),
        )
        .child(
          inspected
            ? U.inspector(view, t, font, KIT, inspected, inspectedThread, live)
            : loadingThread
              ? U.threadSkeleton(t, KIT)
              : view.renderMessages(t, font, me, activePeer),
        ),
    )
    .when(!initialLoading && !computer && (!me || peers.length === 0), (el) =>
      el.child(view.renderEmpty(t, me?.isShell ? null : (me?.name || null), Boolean(me?.isShell))),
    )
    // My Computer: list view.
    .when(!initialLoading && mode === "list", (el) => {
      const any = sections.channels.length + sections.remote.length + sections.local.length > 0;

      return el
        .child(any ? U.computerList(view, t, font, KIT, sections, view.localOpen) : U.computerEmpty(t, KIT));
    })
    // My Computer: remote TalkTo thread (unified single header).
    .when(!initialLoading && remoteOpen, (el) =>
      el
        .child(
          U.threadHeader(view, t, font, KIT, {
            mode: "remote",
            row: openRow,
            jump,
            live,
            hasMessages: messages.length > 0,
            onBack: (bcx) => view.closeThread(bcx),
          }),
        )
        .child(
          inspected
            ? U.inspector(view, t, font, KIT, inspected, inspectedThread, live)
            : loadingThread
              ? U.threadSkeleton(t, KIT)
              : U.remoteStream(view, t, font, KIT, openThread, messages, live),
        ),
    )
    // My Computer: local or bot thread (unified single header — no triple bar stack!).
    .when(!initialLoading && localOpen, (el) =>
      el
        .child(
          U.threadHeader(view, t, font, KIT, {
            mode: "local",
            row: openRow,
            me: openRow.me,
            peer: openRow.peer,
            live,
            hasMessages: messages.length > 0,
            onBack: (bcx) => view.closeThread(bcx),
            onPeek: (pcx) => {
              run("terminal.peek", { terminal: openRow.peer.peerAddress });
              pcx.notify();
            },
          }),
        )
        .child(
          inspected
            ? U.inspector(view, t, font, KIT, inspected, inspectedThread, live)
            : loadingThread
              ? U.threadSkeleton(t, KIT)
              : view.renderMessages(t, font, openRow.me, openRow.peer),
        ),
    );

  reclaimStops(view);

  return tree;
}
