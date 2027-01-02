// Herdr Chats drawing: scope switcher,
// "My Computer" list, thread header, remote messages
// and message details.
// Drawing only: every rule lives in model.js. `view` is the Chats instance, `K` its shared helpers.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  DEFAULT_MSG_WINDOW,
  SCOPES,
  annotateMessageBursts,
  cleanPreviewMemo,
  clipLongMessage,
  dayBounds,
  formatClock,
  formatRelativeTime,
  mentionBlocks,
  messageView,
  parseMessageBlocks,
  provenanceRows,
  rawEventFile,
  threadHeaderMeta,
  windowMessages,
} from "./model.js";
import { badge, blank, chip, count, sectionHead, sectionLabel as groupLabel, segmented } from "./ui/parts.js";
import { GROUP_GAP, button } from "./ui/button.js";
import { RADIUS, ROW, TEXT } from "./ui/tokens.js";

const CLEAR = "#00000000";

/** The topic of a message that carries a `[topic]` prefix, above its body. */
export function structuredHeaderStrip(t, parsed) {
  if (!parsed?.structured || !parsed.tag) return null;
  return div().w_full().mb(4).truncate().text_size(TEXT.label).text_color(t.dim).child(parsed.tag);
}

/** The day, where it changes. */
export function dayDivider(t, day, topSpace = false) {
  return h_flex()
    .w_full()
    .when(topSpace, (el) => el.mt(10))
    .my(6)
    .justify_center()
    .child(div().text_size(TEXT.label).text_color(t.dim).child(day));
}

/** A message's fill: outgoing ones are tinted, incoming ones plain; the chosen one is a step stronger. */
export const messageFill = (t, K, outgoing, selected) =>
  outgoing ? K.alpha(t.accent, selected ? "30" : "14") : selected ? K.alpha(t.foreground, "12") : CLEAR;

/** Who and when, over the first message of a run from one sender. */
export function messageMeta(t, name, ts, urgent = false) {
  const clock = formatClock(ts);
  return h_flex()
    .max_w_full()
    .px(8)
    .gap(6)
    .items_center()
    .text_size(TEXT.label)
    .text_color(t.dim)
    .child(div().min_w(0).max_w(190).truncate().font_medium().text_color(t.muted).child(name))
    .when(urgent, (el) => el.child(div().flex_none().font_medium().text_color(t.blocked ?? t.ansi1 ?? t.muted).child("Urgent")))
    .when(Boolean(clock), (el) => el.child(div().flex_none().child(clock)));
}

/** Multi-paragraph structured message body with headings, lists, @mention tinting, and Show full / Collapse. */
function annotateWindowUncached(messages, limit) {
  const { visible, hiddenCount } = windowMessages(messages, limit);
  return { visible, hiddenCount, annotated: annotateMessageBursts(visible, dayBounds(Date.now())) };
}

export function messageParagraphs(view, t, font, K, text, { selfNames = [], mentionHighlight = false, expandKey = null, mv = null } = {}) {
  const expanded = Boolean(expandKey && view.expandedMsgs?.has(expandKey));
  // `mv` (messageView) carries the clip and blocks already worked out for this message.
  const clipped = mv ? mv.clip : clipLongMessage(text);
  const blocks = mv ? mv.blocks(expanded) : parseMessageBlocks(clipped.truncated && !expanded ? clipped.preview : clipped.full);
  const mine = t.accent;
  const other = t.ansi6 ?? t.accent;

  const renderText = (content, { size = TEXT.title, lineHeight = "21px", flex1 = false, color = t.foreground, semibold = false } = {}) => {
    const base = (el) =>
      el
        .when(flex1, (x) => x.flex_1().min_w(0))
        .when(!flex1, (x) => x.w_full())
        .whitespace_normal()
        .text_size(size)
        .line_height(lineHeight)
        .when(semibold, (x) => x.font_semibold())
        .text_color(color);

    if (!mentionHighlight || !content.includes("@")) {
      return base(div()).child(content);
    }
    const mBlocks = mentionBlocks(content, selfNames);
    return v_flex()
      .when(flex1, (x) => x.flex_1().min_w(0))
      .when(!flex1, (x) => x.w_full())
      .gap(3)
      .children(
        mBlocks.map((b) => {
          if (!b.parts) {
            return div()
              .w_full()
              .whitespace_normal()
              .text_size(size)
              .line_height(lineHeight)
              .when(semibold, (x) => x.font_semibold())
              .text_color(color)
              .child(b.text);
          }
          const words = [];
          for (const part of b.parts) {
            const el = div()
              .flex_none()
              .text_size(size)
              .line_height(lineHeight)
              .when(part.mention, (x) => x.font_medium())
              .when(!part.mention && semibold, (x) => x.font_semibold())
              .text_color(part.mention ? (part.self ? mine : other) : color)
              .child(part.text);
            if (part.glue && words.length) words[words.length - 1].push(el);
            else words.push([el]);
          }
          return h_flex()
            .w_full()
            .flex_wrap()
            .gap_x(4)
            .children(words.map((group) => (group.length === 1 ? group[0] : h_flex().flex_none().children(group))));
        }),
      );
  };

  const renderBlock = (block, idx) => {
    if (block.kind === "heading") {
      return div()
        .w_full()
        .when(idx > 0, (el) => el.mt(4))
        .child(renderText(block.text, { size: TEXT.title, lineHeight: "21px", color: t.foreground, semibold: true }));
    }
    if (block.kind === "bullets") {
      return v_flex()
        .w_full()
        .gap(5)
        .children(
          block.items.map((item) =>
            h_flex()
              .w_full()
              .min_w(0)
              .pl(10)
              .gap(8)
              .items_start()
              .child(
                div()
                  .flex_none()
                  .text_size(TEXT.body)
                  .line_height("19px")
                  .text_color(t.dim)
                  .child("•"),
              )
              .child(renderText(item, { size: TEXT.body, lineHeight: "19px", flex1: true, color: t.foreground })),
          ),
        );
    }
    if (block.kind === "ordered") {
      return v_flex()
        .w_full()
        .gap(5)
        .children(
          block.items.map((item) =>
            h_flex()
              .w_full()
              .min_w(0)
              .pl(10)
              .gap(7)
              .items_start()
              .child(
                K.withMono(
                  font,
                  div()
                    .flex_none()
                    .text_size(TEXT.body)
                    .line_height("19px")
                    .text_color(t.dim)
                    .child(`${item.num}.`),
                ),
              )
              .child(renderText(item.text, { size: TEXT.body, lineHeight: "19px", flex1: true, color: t.foreground })),
          ),
        );
    }
    return renderText(block.text, { size: TEXT.title, lineHeight: "21px", color: t.foreground });
  };

  const toggleId = expandKey ? `chats-expand-${expandKey.replace(/[^a-zA-Z0-9_-]/g, "_")}` : null;
  return v_flex()
    .w_full()
    .gap(10)
    .children(blocks.map(renderBlock))
    .when(clipped.truncated && Boolean(expandKey), (el) =>
      el.child(
        h_flex()
          .id(toggleId)
          .cursor_pointer()
          .role("button")
          .accessibility_label(expanded ? "Show less of this message" : "Show the whole message")
          .text_size(TEXT.body)
          .text_color(t.accent)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); view.toggleExpandMessage(expandKey, cx); })
          .child(expanded ? "Show less" : "Show more"),
      ),
    );
}

/** A remote actor has no harness we know: mark it with its initial inside a tinted rounded tile. */
export function actorBadge(t, font, K, name, size = 28, radius = RADIUS.lg) {
  const letter = (String(name || "?").trim().replace(/^[#@]/, "")[0] || "?").toUpperCase();
  const tone = t.ansi6 ?? t.accent;
  const textSize = size <= 18 ? TEXT.micro : size <= 24 ? TEXT.label : TEXT.body;
  return h_flex()
    .size(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(radius)
    .bg(K.alpha(tone, "1f"))
    .border_1()
    .border_color(K.alpha(tone, "33"))
    .child(
      K.withMono(
        font,
        div()
          .text_size(textSize)
          .font_semibold()
          .text_color(tone)
          .child(letter),
      ),
    );
}

export function channelBadge(t, K, size = 28, radius = RADIUS.lg) {
  return h_flex()
    .size(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(radius)
    .bg(K.alpha(t.foreground, "0c"))
    .border_1()
    .border_color(K.alpha(t.foreground, "16"))
    .child(svg(`${K.MOD}/icons/hash.svg`).size(Math.max(11, Math.round(size * 0.48))).text_color(t.muted));
}

export function rowBadge(t, font, K, row, size = 28, radius = RADIUS.lg) {
  if (row.kind === "channel") return channelBadge(t, K, size, radius);
  if (row.kind === "dm") return actorBadge(t, font, K, row.title, size, radius);
  if (row.external) return K.programBadge(t, font, row.peer.peerProgram, row.peer.peerProgramObj, size, radius);
  return K.programBadge(t, font, row.peer?.peerProgram || row.me.programKey, row.peer?.peerProgram ? row.peer.peerProgramObj : row.me.program, size, radius);
}

/** Which terminal a message woke, under it; a press goes there while it is live. */
function wakeReceipt(view, t, w, id, alive) {
  return div()
    .id(id)
    .px(8)
    .truncate()
    .text_size(TEXT.label)
    .text_color(t.dim)
    .when(alive, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .role("button")
        .accessibility_label(`Go to ${w.address}`)
        .tooltip(`Go to ${w.address} (⌘↵)`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); view.jumpTo(w.address, cx); }),
    )
    .child(`Woke ${w.name || w.address || "a terminal"}`);
}

/** List-view top bar: which chats the list shows. */
export function scopeBar(view, t, scope) {
  return h_flex()
    .id("chats-scope-bar")
    .flex_none()
    .w_full()
    .h(40)
    .px(12)
    .items_center()
    .overflow_hidden()
    .bg(t.chrome)
    .border_b_1()
    .border_color(t.border)
    .child(
      segmented(t, "chats-scope", {
        items: SCOPES.map((s) => ({ key: s.id, label: s.label })),
        value: scope,
        pick: (id, cx) => view.setScope(id, cx),
        cellId: (id) => `chats-scope-${id}`,
        wrap: (cell, s) => cell.cursor_pointer().accessibility_label(`Show ${s.label}`).tooltip(`${s.label} (s)`),
      }),
    );
}

export function sectionLabel(t, K, id, label, countText = null, { first = false, onClick = null, open = null } = {}) {
  return sectionHead(t, `chats-section-${id}`, label, {
    px: 8,
    toggle: onClick ?? undefined,
    arrow: open === null ? undefined : `${K.MOD}/icons/${open ? "chevron-down" : "chevron-right"}.svg`,
  })
    .w_full()
    .mt(first ? 4 : 10)
    .when(Boolean(countText), (el) => el.child(count(t, countText)));
}

function listRow(view, t, font, K, row, cursor, now, indent = false) {
  const active = row.threadId === cursor;
  const relTime = formatRelativeTime(row.lastAt, now);
  const prev = cleanPreviewMemo(row.preview);
  const titleText = indent ? (row.serverName || row.me?.name || row.title) : row.kind === "channel" ? row.title.replace(/^#/, "") : row.title;
  return h_flex()
    .id(`chats-urow-${row.threadId}`)
    .w_full()
    .flex_none()
    .px(8)
    .py(8)
    .gap(10)
    .items_center()
    .rounded(RADIUS.lg)
    .bg(active ? t.selected : CLEAR)
    .when(!active, (el) => el.hover((s) => s.bg(K.alpha(t.foreground, "09"))))
    .cursor_pointer()
    .role("button")
    .accessibility_label(`Open ${row.title}`)
    .on_click((_e, cx) => view.openThread(row.threadId, cx))
    .child(
      indent
        ? div().w(ROW.md).flex_none()
        : rowBadge(t, font, K, row, ROW.md, RADIUS.lg),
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
                .text_color(indent ? t.muted : t.foreground)
                .child(titleText),
            )
            .child(div().flex_1().min_w(4))
            .when(Boolean(relTime), (el) =>
              el.child(K.withMono(font, div().flex_none().text_size(TEXT.label).text_color(t.dim).child(relTime))),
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
                .child(prev.text || `${row.count} ${row.count === 1 ? "message" : "messages"}`),
            ),
        ),
    );
}

/** The My Computer list. Every row and label is a direct child, so `rowIndex` can drive scroll_to_item. */
export function computerList(view, t, font, K, sections, localOpen) {
  const items = [];
  const rowIndex = new Map();
  const now = Date.now();
  let hadSection = false;
  const push = (row, indent = false) => {
    rowIndex.set(row.threadId, items.length);
    items.push(listRow(view, t, font, K, row, view.cursorId, now, indent));
  };

  if (sections.channels.length) {
    items.push(sectionLabel(t, K, "channels", "Channels", null, { first: !hadSection }));
    hadSection = true;
    for (const row of sections.channels) push(row);
  }
  if (sections.remote.length) {
    items.push(sectionLabel(t, K, "remote", "Remote", null, { first: !hadSection }));
    hadSection = true;
    for (const group of sections.remote) {
      group.rows.forEach((row, i) => push(row, i > 0));
    }
  }
  if (sections.local.length) {
    items.push(
      sectionLabel(t, K, "local", "Local", localOpen ? null : String(sections.local.length), {
        first: !hadSection,
        onClick: (cx) => view.toggleLocal(cx),
        open: localOpen,
      }),
    );
    hadSection = true;
    if (localOpen) for (const row of sections.local) push(row);
  }
  view.listRowIndex = rowIndex;

  return v_flex()
    .id("chats-unified-list")
    .flex_1()
    .min_h(0)
    .w_full()
    .px(8)
    .pt(4)
    .pb(10)
    .gap(2)
    .overflow_y_scrollbar()
    .track_scroll(view.listScroll)
    .children(items);
}

export function computerEmpty(t, K) {
  return blank(t, "chats-list-empty", { icon: `${K.MOD}/icons/message-square.svg`, title: "No chats yet" }).flex_1().min_h(0);
}

/** A 24px header button. Its press still reaches the root, which takes the keyboard. */
function headerIconBtn(view, t, K, { id, icon, label, active = false, onClick }) {
  return button(t, id, {
    icon: `${K.MOD}/icons/${icon}.svg`,
    label,
    on: active,
    color: active ? t.accent : undefined,
    hot: view.hot === id,
  })
    .cursor_pointer()
    .tooltip(label)
    .on_hover((on, cx) => view.setHot(id, on, cx))
    .on_click((_e, cx) => {
      view.hot = null;
      onClick(cx);
    });
}

/** The one header over an open thread: back, who it is with, and what can be done. */
export function threadHeader(view, t, font, K, {
  mode,
  row = null,
  me = null,
  peer = null,
  jump = null,
  live = null,
  hasMessages = false,
  onBack,
  onPeek = null,
}) {
  const meta = threadHeaderMeta({ mode, row, me, peer, jump, live });
  const closed = Boolean(peer?.exited);

  return h_flex()
    .id("chats-thread-header")
    .flex_none()
    .w_full()
    .h(40)
    .px(12)
    .gap(8)
    .items_center()
    .overflow_hidden()
    .bg(t.chrome)
    .border_b_1()
    .border_color(t.border)
    .child(headerIconBtn(view, t, K, { id: "chats-thread-back", icon: "chevron-left", label: "Back to chats (Esc)", onClick: onBack }))
    .child(
      h_flex()
        .flex_1()
        .min_w(0)
        .gap(8)
        .items_center()
        .child(div().min_w(0).truncate().text_size(TEXT.title).font_semibold().text_color(t.foreground).child(meta.title))
        .when(closed, (el) => el.child(div().flex_none().text_size(TEXT.label).text_color(t.dim).child("Closed"))),
    )
    .child(
      h_flex()
        .flex_none()
        .gap(GROUP_GAP)
        .items_center()
        .when(meta.canPeek && Boolean(onPeek), (el) =>
          el.child(
            headerIconBtn(view, t, K, {
              id: "chats-hdr-peek",
              icon: "eye",
              label: "Peek terminal (p)",
              onClick: onPeek,
            }),
          ),
        )
        .when(hasMessages, (el) =>
          el.child(
            headerIconBtn(view, t, K, {
              id: "chats-hdr-inspect",
              icon: "info",
              label: "Message details (i)",
              active: Boolean(view.inspecting),
              onClick: (cx) => view.toggleInspector(cx),
            }),
          ),
        )
        .when(Boolean(meta.jumpAddress), (el) =>
          el.child(
            headerIconBtn(view, t, K, {
              id: "chats-hdr-jump",
              icon: "terminal",
              label: `Go to ${meta.jumpAddress} (⌘↵)`,
              onClick: (cx) => view.jumpTo(meta.jumpAddress, cx),
            }),
          ),
        ),
    );
}

/** A TalkTo channel or direct chat: each message, and the terminals it woke. */
export function remoteStream(view, t, font, K, thread, messages, live) {
  const { visible, hiddenCount, annotated } = view.annotatedWindow
    ? view.annotatedWindow(messages, view.msgWindow)
    : annotateWindowUncached(messages, view.msgWindow);
  const selfNames = [thread?.selfName].filter(Boolean);
  const isChannel = thread?.type === "channel";
  const selectedId = view.selMsgId || visible[visible.length - 1]?.id || null;
  const items = [];
  const msgIndex = new Map();
  const expandKeys = new Map();

  if (hiddenCount > 0) {
    items.push(
      h_flex()
        .w_full()
        .py(4)
        .justify_center()
        .child(
          button(t, "chats-remote-earlier", {
            variant: "outline",
            text: "Show earlier",
            act: (cx) => {
              view.msgWindow += DEFAULT_MSG_WINDOW;
              cx.notify();
            },
          }),
        ),
    );
  }

  annotated.forEach(({ message: m, day, dayBreak, sameAsPrev }, i) => {
    if (dayBreak) items.push(dayDivider(t, day, i > 0));

    const selected = Boolean(view.selMsgId) && m.id === selectedId;
    const outbound = Boolean(m.outbound);
    const rightSide = !isChannel && outbound;
    const name = m.fromName || (outbound ? thread?.selfName : null) || m.from || "unknown";
    const mv = messageView(m);
    const parsed = mv.parsed;
    const bodyText = mv.bodyText;
    const headerStrip = structuredHeaderStrip(t, parsed);
    const expandKey = `${thread?.id || "remote"}:${m.id || i}:${i}`;
    if (mv.clip.truncated) expandKeys.set(m.id, expandKey);
    const cardBg = messageFill(t, K, outbound, selected);
    const metaRow = sameAsPrev ? null : messageMeta(t, name, m.ts, Boolean(m.isUrgent));

    const card = v_flex()
      .id(`chats-rmsg-${i}`)
      .max_w_full()
      .px(8)
      .py(outbound ? 8 : 2)
      .rounded(RADIUS.lg)
      .bg(cardBg)
      .cursor_pointer()
      .on_click((_e, cx) => view.selectMessage(m.id, cx))
      .when(Boolean(headerStrip), (el) => el.child(headerStrip))
      .child(
        messageParagraphs(view, t, font, K, bodyText, {
          selfNames,
          mentionHighlight: true,
          expandKey,
          mv,
        }),
      )
      .when(Boolean(m.partial), (el) =>
        el.child(div().mt(6).text_size(TEXT.label).text_color(t.dim).child("First line only")),
      );

    const receipts = m.wakes.map((w, j) =>
      wakeReceipt(view, t, w, `chats-wake-${i}-${j}`, Boolean(w.address && live.has(w.address))));

    const col = v_flex()
      .min_w(0)
      .max_w(640)
      .when(isChannel, (el) => el.flex_1())
      .gap(4)
      .when(rightSide, (el) => el.items_end())
      .when(!rightSide, (el) => el.items_start())
      .when(Boolean(metaRow), (el) => el.child(metaRow))
      .child(card)
      .children(receipts);

    msgIndex.set(m.id, items.length);
    items.push(
      h_flex()
        .w_full()
        .when(!sameAsPrev && i > 0 && !dayBreak, (el) => el.mt(14))
        .when(sameAsPrev, (el) => el.mt(4))
        .when(!isChannel && rightSide, (el) => el.pl(36).pr(8).justify_end())
        .when(!isChannel && !rightSide, (el) => el.pr(28).justify_start())
        .when(isChannel, (el) => el.justify_start())
        .child(col),
    );
  });

  view.msgRowIndex = msgIndex;
  view.visibleMsgIds = visible.map((m) => m.id);
  view.visibleMsgExpandKeys = expandKeys;

  return v_flex()
    .id("chats-remote-stream")
    .flex_1()
    .min_h(0)
    .w_full()
    .px(4)
    .py(10)
    .overflow_y_scrollbar()
    .track_scroll(view.scroll)
    .children(items);
}

/** Everything recorded about one message: its ids, its terminals and its text as it was sent. */
export function inspector(view, t, font, K, message, thread, live) {
  const rows = provenanceRows(message, thread, view.index);
  const file = rawEventFile(view.storeDir, message);
  const allRows = [
    ...rows.map((r, i) => ({
      id: `r-${i}`,
      label: r.label,
      value: r.value,
      onClick: r.terminal && live.has(r.terminal) ? (_e, cx) => view.jumpTo(r.terminal, cx) : null,
    })),
    ...(file ? [{ id: "file", label: "log file", value: file, onClick: () => view.openInFiles(file) }] : []),
  ];

  return v_flex()
    .id("chats-inspector")
    .flex_1()
    .min_h(0)
    .w_full()
    .bg(t.background)
    .child(
      v_flex()
        .id("chats-prov-scroll")
        .flex_1()
        .min_h(0)
        .w_full()
        .p(12)
        .gap(10)
        .overflow_y_scrollbar()
        .child(
          v_flex()
            .w_full()
            .children(
              allRows.map((r) =>
                h_flex()
                  .id(`chats-prov-${r.id}`)
                  .w_full()
                  .px(8)
                  .py(4)
                  .rounded(RADIUS.md)
                  .gap(10)
                  .items_start()
                  .when(Boolean(r.onClick), (el) =>
                    el
                      .cursor_pointer()
                      .role("button")
                      .hover((s) => s.bg(K.alpha(t.foreground, "0a")))
                      .on_click(r.onClick),
                  )
                  .child(
                    div()
                      .w(96)
                      .flex_none()
                      .text_size(TEXT.label)
                      .font_medium()
                      .text_color(t.dim)
                      .child(r.label),
                  )
                  .child(
                    K.withMono(
                      font,
                      div()
                        .flex_1()
                        .min_w(0)
                        .whitespace_normal()
                        .text_size(TEXT.label)
                        .line_height("17px")
                        .text_color(r.onClick ? t.accent : t.foreground)
                        .child(String(r.value)),
                    ),
                  ),
              ),
            ),
        )
        .when(Boolean(message.text), (el) =>
          el.child(
            v_flex()
              .w_full()
              .px(8)
              .gap(6)
              .child(groupLabel(t, "As sent"))
              .child(
                div()
                  .w_full()
                  .whitespace_normal()
                  .text_size(TEXT.body)
                  .line_height("18px")
                  .text_color(t.muted)
                  .child(message.text),
              ),
          ),
        ),
    );
}
