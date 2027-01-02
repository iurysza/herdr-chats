// Herdr Chats drawing: remote messages, message details inspector, and re-exports of
// unified-blocks.js and unified-chrome.js.
// Drawing only: every rule lives in model.js. `view` is the Chats instance, `K` its shared helpers.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  DEFAULT_MSG_WINDOW,
  cleanPreviewMemo,
  formatClock,
  messageView,
  provenanceRows,
  rawEventFile,
} from "./model.js";
import { sectionLabel as groupLabel } from "./ui/parts.js";
import { button } from "./ui/button.js";
import { RADIUS, TEXT } from "./ui/tokens.js";
import {
  dayDivider,
  messageFill,
  messageMeta,
  messageParagraphs,
  structuredHeaderStrip,
} from "./unified-blocks.js";

export * from "./unified-blocks.js";

export * from "./unified-chrome.js";

/** Which terminal a message woke, under it; a press goes there while it is live. */
function wakeReceipt(view, t, K, w, id, alive) {
  const el = div()
    .id(id)
    .px(8)
    .truncate()
    .text_size(TEXT.label)
    .text_color(t.dim)
    .when(alive, (x) =>
      x
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .role("button")
        .accessibility_label(`Go to ${w.address}`)
        .tooltip(`Go to ${w.address} (⌘↵)`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); view.jumpTo(w.address, cx); }),
    )
    .child(`Woke ${w.name || w.address || "a terminal"}`);

  return alive ? K.stop(view, t, id, el, RADIUS.sm, { act: (cx) => view.jumpTo(w.address, cx) }) : el;
}

/** A TalkTo channel or direct chat: each message, and the terminals it woke. */
export function remoteStream(view, t, font, K, thread, messages, live) {
  const { visible, hiddenCount, annotated } = view.annotatedWindow(messages, view.msgWindow);
  const selfNames = [thread?.selfName].filter(Boolean);
  const isChannel = thread?.type === "channel";
  const items = [];
  const msgIndex = new Map();
  const expandKeys = new Map();

  if (hiddenCount > 0) {
    const loadMore = (cx) => {
      const willClear = hiddenCount <= DEFAULT_MSG_WINDOW;
      view.msgWindow += DEFAULT_MSG_WINDOW;

      if (willClear && view.kbFocus) view.listFocus?.focus();
      cx.notify();
    };

    view.stopScrollIndex?.set("chats-remote-earlier", items.length);
    items.push(
      h_flex()
        .w_full()
        .py(4)
        .justify_center()
        .child(
          K.stop(
            view,
            t,
            "chats-remote-earlier",
            button(t, "chats-remote-earlier", {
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

  annotated.forEach(({ message: m, day, dayBreak, sameAsPrev }, i) => {
    if (dayBreak) items.push(dayDivider(t, day, i > 0));

    const selected = Boolean(view.selMsgId) && m.id === view.selMsgId;
    const outbound = Boolean(m.outbound);
    const rightSide = !isChannel && outbound;
    const name = m.fromName || (outbound ? thread?.selfName : null) || m.from || "unknown";
    const mv = messageView(m);
    const parsed = mv.parsed;
    const bodyText = mv.bodyText;
    const headerStrip = structuredHeaderStrip(t, parsed);
    const expandKey = `${thread?.id || "remote"}:${m.id || i}`;

    if (mv.clip.truncated) expandKeys.set(m.id, expandKey);
    const cardBg = messageFill(t, K, outbound, selected);
    const metaRow = sameAsPrev ? null : messageMeta(t, name, m.ts, Boolean(m.isUrgent));

    const msgItemIdx = items.length;
    const msgStopId = `chats-msg-${m.id ?? i}`;
    const clockText = formatClock(m.ts);
    const msgSummary = cleanPreviewMemo(bodyText).text.slice(0, 80);
    const msgLabel = [`Message from ${name}`, clockText || null, msgSummary || null].filter(Boolean).join(" · ");

    if (mv.clip.truncated) {
      view.stopScrollIndex?.set(`chats-expand-${expandKey.replace(/[^a-zA-Z0-9_-]/g, "_")}`, msgItemIdx);
    }

    m.wakes.forEach((_w, j) => view.stopScrollIndex?.set(`chats-wake-${i}-${j}`, msgItemIdx));

    const cardEl = v_flex()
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

    const card = K.stop(view, t, msgStopId, cardEl, RADIUS.lg, {
      role: "button",
      label: msgLabel,
      selected,
      act: (cx) => {
        view.selMsgId = m.id;

        if (mv.clip.truncated) view.toggleExpandMessage(expandKey, cx);
        else cx.notify();
      },
    });

    const receipts = m.wakes.map((w, j) =>
      wakeReceipt(view, t, K, w, `chats-wake-${i}-${j}`, Boolean(w.address && live.has(w.address))));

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
      ariaLabel: r.terminal && live.has(r.terminal) ? `Jump to ${r.label} ${r.terminal}` : null,
      act: r.terminal && live.has(r.terminal) ? (cx) => view.jumpTo(r.terminal, cx) : null,
    })),
    ...(file ? [{ id: "file", label: "log file", value: file, ariaLabel: `Open raw event file ${file}`, act: () => view.openInFiles(file) }] : []),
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
              allRows.map((r) => {
                const rowId = `chats-prov-${r.id}`;

                const rowEl = h_flex()
                  .id(rowId)
                  .w_full()
                  .px(8)
                  .py(4)
                  .rounded(RADIUS.md)
                  .gap(10)
                  .items_start()
                  .when(Boolean(r.act), (el) =>
                    el
                      .cursor_pointer()
                      .role("button")
                      .accessibility_label(r.ariaLabel)
                      .hover((s) => s.bg(K.alpha(t.foreground, "0a")))
                      .on_click((_e, cx) => r.act(cx)),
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
                        .text_color(r.act ? t.accent : t.foreground)
                        .child(String(r.value)),
                    ),
                  );

                return r.act ? K.stop(view, t, rowId, rowEl, RADIUS.sm, { role: "button", label: r.ariaLabel, act: r.act }) : rowEl;
              }),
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
