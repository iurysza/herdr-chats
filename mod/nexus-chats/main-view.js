// "This agent" list, attachment cards, local message stream, and empty-state rendering.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { stop, withFocusRing } from "./focus.js";
import * as U from "./unified.js";
import {
  DEFAULT_MSG_WINDOW,
  addressOfParticipant,
  cleanPreviewMemo,
  formatClock,
  formatRelativeTime,
  messageView,
} from "./model.js";
import { blank } from "./ui/parts.js";
import { button } from "./ui/button.js";
import { RADIUS, ROW, TEXT } from "./ui/tokens.js";
import {
  KIT,
  MOD,
  alpha,
  isSyntheticPutMessage,
  programBadge,
  withMono,
} from "./main-kit.js";

export function renderPeerRow(view, t, font, p, now) {
  const active = p.threadId === view.peerCursorId;
  const rowId = `chats-row-${p.threadId}`;
  const rootRing = Boolean(active && view.kbFocus && view.listFocus?.is_focused?.());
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
    .bg(active ? t.selected : "#00000000")
    .when(!active, (el) => el.hover((s) => s.bg(alpha(t.foreground, "09"))))
    .cursor_pointer()
    .role("button")
    .accessibility_label(`Open chat with ${p.peerName}`)
    .when(rootRing, (el) => el.aria_active_descendant())
    .on_click((_e, cx) => view.selectThread(p.threadId, cx))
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
                .font_medium()
                .text_color(active ? t.foreground : p.exited ? t.muted : t.foreground)
                .child(p.peerName),
            )
            .child(div().flex_1().min_w(4))
            .when(Boolean(relTime), (el) =>
              el.child(withMono(font, div().flex_none().min_w(32).text_right().text_size(TEXT.label).text_color(t.dim).child(relTime))),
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

  const wrapped = stop(view, t, rowId, row, RADIUS.lg, { act: (cx) => view.selectThread(p.threadId, cx) });

  return rootRing ? withFocusRing(wrapped, t, RADIUS.lg) : wrapped;
}

export function renderAllList(view, t, font, peers) {
  const now = Date.now();
  const sections = view.peerSections(peers);
  const items = [];
  const rowIndex = new Map();

  if (sections.every((sec) => sec.id === "closed")) {
    items.push(
      div().px(8).py(8).text_size(TEXT.body).text_color(t.dim).child("No active chats"),
    );
  }

  for (const { id, label, foldable, peers: rows } of sections) {
    const open = !foldable || !view.foldedPeers.has(id);

    if (foldable) view.stopScrollIndex.set(`chats-section-${id}`, items.length);
    items.push(
      U.sectionLabel(t, KIT, id, label, open ? null : String(rows.length), {
        first: items.length === 0,
        onClick: foldable ? (cx) => view.togglePeerSection(id, cx) : null,
        open: foldable ? open : null,
        view,
      }),
    );

    if (!open) continue;

    for (const p of rows) {
      rowIndex.set(p.threadId, items.length);
      items.push(view.renderPeerRow(t, font, p, now));
    }
  }

  view.peerRowIndex = rowIndex;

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
    .track_scroll(view.scroll)
    .children(items);
}

export function renderAttachment(view, t, font, att, key, { compact = false, first = false } = {}) {
  if (!att) return null;
  const attId = `chat-att-${key}`;
  const hot = view.hot === attId;
  const relImg = att.isImage && att.path ? view.cachedImages.get(att.path) : null;
  const imgFailed = Boolean(att.isImage && att.path && view.failedImages.has(att.path));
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
      .on_hover((on, cx) => view.setHot(attId, on, cx))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        view.openInFiles(att.path);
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
              : div().text_size(TEXT.label).text_color(t.dim).child(imgFailed ? "Image unavailable" : "Loading"),
          ),
      )
      .child(
        h_flex()
          .w_full()
          .px(8)
          .py(5)
          .items_center()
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
          ),
      );

    return stop(view, t, attId, card, RADIUS.md, { act: () => view.openInFiles(att.path) });
  }

  const fileCard = h_flex()
    .id(attId)
    .when(topMargin > 0, (el) => el.mt(topMargin))
    .max_w_full()
    .px(8)
    .py(6)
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
    .on_hover((on, cx) => view.setHot(attId, on, cx))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      view.openInFiles(att.path);
    })
    .child(svg(`${MOD}/icons/paperclip.svg`).size(13).flex_none().text_color(hot ? t.foreground : t.muted))
    .child(div().min_w(0).truncate().text_size(TEXT.body).font_medium().text_color(t.foreground).child(att.name || "attachment"));

  return stop(view, t, attId, fileCard, RADIUS.md, { act: () => view.openInFiles(att.path) });
}

export function renderMessages(view, t, font, me, peer) {
  const { visible, hiddenCount, annotated } = view.annotatedWindow(view.messages, view.msgWindow);
  const items = [];
  const msgIndex = new Map();
  const expandKeys = new Map();

  if (hiddenCount > 0) {
    const loadMore = (cx) => {
      const willClear = hiddenCount <= DEFAULT_MSG_WINDOW;
      view.msgWindow += DEFAULT_MSG_WINDOW;

      if (willClear && view.kbFocus) view.listFocus.focus();
      cx.notify();
    };

    view.stopScrollIndex.set("chats-load-earlier", items.length);
    items.push(
      h_flex()
        .w_full()
        .py(4)
        .justify_center()
        .child(
          stop(
            view,
            t,
            "chats-load-earlier",
            button(t, "chats-load-earlier", {
              variant: "outline",
              text: "Show earlier",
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

    if (dayBreak) items.push(U.dayDivider(t, day, i > 0));

    const isHuman = m.from === "human" || m.fromAddress === "human";
    const isMe = !isHuman && (m.from === peer.myId || (m.fromAddress || addressOfParticipant(m.from)) === me.address);
    const rightSide = isMe || isHuman;
    const storedSender = view.index?.agents?.[m.from] || null;

    // Use resolved peerName (handles live tabs & recovered historical worker names without Lead collisions).
    const senderName = isHuman
      ? "You"
      : isMe
        ? (me.name || peer.myStoredName || storedSender?.name || m.fromName)
        : (peer.peerName || storedSender?.name || m.fromName);

    const selected = Boolean(view.selMsgId) && m.id === view.selMsgId;
    const bubbleBg = U.messageFill(t, KIT, rightSide, selected);

    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    const showText = Boolean(m.text) && !isSyntheticPutMessage(m, atts);
    const isMediaOnly = !showText && atts.length > 0 && atts.every((a) => a?.isImage);
    const isFilesOnly = !showText && atts.length > 0 && !isMediaOnly;
    const mv = showText ? messageView(m) : null;
    const parsed = mv ? mv.parsed : null;
    const bodyText = mv ? mv.bodyText : (m.text || "");
    const headerStrip = parsed ? U.structuredHeaderStrip(t, parsed) : null;
    const expandKey = `${peer.threadId || "local"}:${m.id || i}`;

    if (mv && mv.clip.truncated) expandKeys.set(m.id, expandKey);

    const metaRow = sameAsPrev ? null : U.messageMeta(t, senderName, m.ts);

    const msgItemIdx = items.length;
    const msgStopId = `chats-msg-${m.id ?? i}`;
    const clockText = formatClock(m.ts);
    const msgSummary = cleanPreviewMemo(bodyText).text.slice(0, 80);

    const msgLabel = [
      `Message from ${senderName}`,
      clockText || null,
      msgSummary || (atts.length ? `${atts.length} ${atts.length === 1 ? "attachment" : "attachments"}` : null),
    ].filter(Boolean).join(" · ");

    if (mv && mv.clip.truncated) {
      view.stopScrollIndex.set(`chats-expand-${expandKey.replace(/[^a-zA-Z0-9_-]/g, "_")}`, msgItemIdx);
    }

    atts.forEach((_att, j) => view.stopScrollIndex.set(`chat-att-${i}-${j}`, msgItemIdx));

    const bubbleEl = v_flex()
      .id(`chats-lmsg-${i}`)
      .max_w_full()
      .when(isMediaOnly, (el) => el.px(8).py(4))
      .when(isFilesOnly, (el) => el.px(8).py(4))
      .when(!isMediaOnly && !isFilesOnly, (el) => el.px(8).py(rightSide ? 8 : 2))
      .rounded(RADIUS.lg)
      .bg(bubbleBg)
      .cursor_pointer()
      .on_click((_e, cx) => view.selectMessage(m.id, cx))
      .when(Boolean(headerStrip), (el) => el.child(headerStrip))
      .when(showText, (el) =>
        el.child(
          U.messageParagraphs(view, t, font, KIT, bodyText, {
            mentionHighlight: false,
            expandKey,
            mv,
          }),
        ),
      )
      .children(
        atts
          .map((att, j) => view.renderAttachment(t, font, att, `${i}-${j}`, { compact: !showText, first: j === 0 }))
          .filter(Boolean),
      );

    const bubble = stop(view, t, msgStopId, bubbleEl, RADIUS.lg, {
      role: "button",
      label: msgLabel,
      selected,
      act: (cx) => {
        view.selMsgId = m.id;

        if (mv && mv.clip.truncated) view.toggleExpandMessage(expandKey, cx);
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
        .when(sameAsPrev, (el) => el.mt(4))
        .when(rightSide, (el) => el.pl(36).pr(8).justify_end())
        .when(!rightSide, (el) => el.pr(28).justify_start())
        .child(bubbleCol),
    );
  }

  view.msgRowIndex = msgIndex;
  view.visibleMsgIds = visible.map((m) => m.id);
  view.visibleMsgExpandKeys = expandKeys;

  return v_flex()
    .id("chats-stream")
    .flex_1()
    .min_h(0)
    .w_full()
    .px(4)
    .py(10)
    .overflow_y_scrollbar()
    .track_scroll(view.scroll)
    .children(items);
}

export function renderEmpty(t, meName, isShell = false) {
  const title = isShell ? "No agent in this tab" : meName ? "No chats yet" : "No agent selected";
  const hint = isShell || !meName ? undefined : "Messages this agent sends or gets with hc send appear here.";

  return blank(t, "chats-empty", { icon: `${MOD}/icons/message-square.svg`, title, hint }).flex_1().min_h(0);
}
