// Herdr Chats chrome & list drawing: badges, scope switcher, "My Computer" list,
// loading skeletons, and thread header.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  SCOPES,
  cleanPreviewMemo,
  formatRelativeTime,
  threadHeaderMeta,
} from "./model.js";
import { blank, count, sectionHead, segmented } from "./ui/parts.js";
import { GROUP_GAP, button } from "./ui/button.js";
import { RADIUS, ROW, TEXT } from "./ui/tokens.js";

const CLEAR = "#00000000";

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

/** List-view top bar: which chats the list shows. */
export function scopeBar(view, t, K, scope) {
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
        wrap: (cell, s) =>
          K.stop(view, t, `chats-scope-${s.key}`, cell.cursor_pointer().tooltip(`${s.label} (s)`), RADIUS.md, {
            label: `Show ${s.label}`,
            act: (cx) => {
              view.setScope(s.key, cx);
              view.focusStop?.(`chats-scope-${s.key}`, cx);
            },
            keyDown: (e, cx) => {
              if (e.modifiers?.platform || e.modifiers?.control || e.modifiers?.alt) return false;
              const k = String(e.key || "").toLowerCase();

              if (k !== "left" && k !== "right") return false;
              const next = SCOPES.find((x) => x.id !== s.key)?.id;

              if (!next) return false;
              view.setScope(next, cx);
              view.focusStop?.(`chats-scope-${next}`, cx);

              return true;
            },
          }),
      }),
    );
}

export function sectionLabel(t, K, id, label, countText = null, { first = false, onClick = null, open = null, view = null } = {}) {
  const secId = `chats-section-${id}`;

  const el = sectionHead(t, secId, label, {
    px: 8,
    toggle: onClick ?? undefined,
    arrow: open === null ? undefined : `${K.MOD}/icons/${open ? "chevron-down" : "chevron-right"}.svg`,
  })
    .w_full()
    .rounded(RADIUS.md)
    .mt(first ? 4 : 10)
    .when(Boolean(countText), (x) => x.child(count(t, countText).min_w(20).text_right()));

  if (!onClick || !view) return el;
  const ariaLabel = open === null ? label : `${label}, ${open ? "expanded" : "collapsed"}`;

  return K.stop(view, t, secId, el, RADIUS.md, { label: ariaLabel, act: (cx) => onClick(cx) });
}

function listRow(view, t, font, K, row, cursor, now, indent = false) {
  const active = row.threadId === cursor;
  const rowId = `chats-urow-${row.threadId}`;
  const rootRing = Boolean(active && view.kbFocus && view.listFocus?.is_focused?.());
  const relTime = formatRelativeTime(row.lastAt, now);
  const prev = cleanPreviewMemo(row.preview);
  const titleText = indent ? (row.serverName || row.me?.name || row.title) : row.kind === "channel" ? row.title.replace(/^#/, "") : row.title;

  const el = h_flex()
    .id(rowId)
    .w_full()
    .flex_none()
    .px(8)
    .py(8)
    .gap(10)
    .items_center()
    .rounded(RADIUS.lg)
    .bg(active ? t.selected : CLEAR)
    .when(!active, (x) => x.hover((s) => s.bg(K.alpha(t.foreground, "09"))))
    .cursor_pointer()
    .role("button")
    .accessibility_label(`Open ${row.title}`)
    .when(rootRing, (x) => x.aria_active_descendant())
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
            .when(Boolean(relTime), (x) =>
              x.child(K.withMono(font, div().flex_none().min_w(32).text_right().text_size(TEXT.label).text_color(t.dim).child(relTime))),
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

  const wrapped = K.stop(view, t, rowId, el, RADIUS.lg, { act: (cx) => view.openThread(row.threadId, cx) });

  return rootRing ? K.withFocusRing(wrapped, t, RADIUS.lg) : wrapped;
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
    view.stopScrollIndex?.set("chats-section-local", items.length);
    items.push(
      sectionLabel(t, K, "local", "Local", localOpen ? null : String(sections.local.length), {
        first: !hadSection,
        onClick: (cx) => view.toggleLocal(cx),
        open: localOpen,
        view,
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
function headerIconBtn(view, t, K, { id, icon, label, active = false, disabled = false, onClick }) {
  const act = (cx) => {
    view.hot = null;
    onClick(cx);
  };

  const el = button(t, id, {
    icon: `${K.MOD}/icons/${icon}.svg`,
    label,
    on: active,
    disabled,
    color: active ? t.accent : undefined,
    hot: !disabled && view.hot === id,
  })
    .tooltip(label)
    .when(!disabled, (x) =>
      x
        .cursor_pointer()
        .on_hover((on, cx) => view.setHot(id, on, cx))
        .on_click((_e, cx) => act(cx)),
    );

  return disabled ? el : K.stop(view, t, id, el, RADIUS.lg, { act });
}

/** Geometry-matched loading skeleton for the list view (same container padding, section header, and 56px rows). */
export function listSkeleton(t, K) {
  const fill = K.alpha(t.foreground, "0d");
  const soft = K.alpha(t.foreground, "08");

  const widths = [
    [112, 210],
    [96, 176],
    [128, 194],
  ];

  return v_flex()
    .id("chats-list-skeleton")
    .flex_1()
    .min_h(0)
    .w_full()
    .px(8)
    .pt(4)
    .pb(10)
    .gap(2)
    .child(
      h_flex()
        .h(ROW.md)
        .w_full()
        .px(8)
        .mt(4)
        .items_center()
        .justify_between()
        .child(div().w(72).h(10).rounded(RADIUS.sm).bg(fill))
        .child(div().w(16).h(10).rounded(RADIUS.sm).bg(soft)),
    )
    .children(
      widths.map(([titleW, bodyW], i) =>
        h_flex()
          .id(`chats-skel-row-${i}`)
          .w_full()
          .flex_none()
          .px(8)
          .py(8)
          .gap(10)
          .items_center()
          .rounded(RADIUS.lg)
          .border_1()
          .border_color(CLEAR)
          .child(div().size(ROW.md).flex_none().rounded(RADIUS.lg).bg(fill))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(5)
              .child(
                h_flex()
                  .w_full()
                  .items_center()
                  .justify_between()
                  .child(div().w(titleW).h(13).rounded(RADIUS.sm).bg(fill))
                  .child(div().w(24).h(10).rounded(RADIUS.sm).bg(soft)),
              )
              .child(div().w(bodyW).max_w_full().h(11).rounded(RADIUS.sm).bg(soft)),
          ),
      ),
    );
}

/** Geometry-matched loading skeleton for a cold thread open (same padding and bubble rhythm). */
export function threadSkeleton(t, K) {
  const soft = K.alpha(t.foreground, "08");

  const rows = [
    { right: false, w: 220, h: 46 },
    { right: true, w: 184, h: 42 },
    { right: false, w: 256, h: 54 },
  ];

  return v_flex()
    .id("chats-thread-skeleton")
    .flex_1()
    .min_h(0)
    .w_full()
    .px(12)
    .py(10)
    .children(
      rows.map((r, i) => {
        const col = v_flex()
          .min_w(0)
          .max_w(640)
          .gap(4)
          .when(r.right, (el) => el.items_end())
          .when(!r.right, (el) => el.items_start())
          .child(div().w(88).h(11).rounded(RADIUS.sm).bg(soft))
          .child(div().w(r.w).max_w_full().h(r.h).rounded(RADIUS.lg).bg(soft));

        return h_flex()
          .id(`chats-skel-msg-${i}`)
          .w_full()
          .when(i > 0, (el) => el.mt(14))
          .when(r.right, (el) => el.pl(28).justify_end())
          .when(!r.right, (el) => el.pr(28).justify_start())
          .items_start()
          .child(col);
      }),
    );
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
        .child(
          headerIconBtn(view, t, K, {
            id: "chats-hdr-inspect",
            icon: "info",
            label: "Message details (i)",
            active: hasMessages && Boolean(view.inspecting),
            disabled: !hasMessages,
            onClick: (cx) => view.toggleInspector(cx),
          }),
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
