// Unified Quiet Dossier UI for Herdr Chats: scope switcher, Linear/Raycast filter pills,
// "My Computer" list, unified single-row thread header, structured message cards, wake receipt
// chips, provenance inspector, and hairline footer.
// Drawing only: every rule lives in model.js. `view` is the Chats instance, `K` its shared helpers.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  DEFAULT_MSG_WINDOW,
  FILTERS,
  SCOPES,
  SCOPE_COMPUTER,
  annotateMessageBursts,
  boundaryLabel,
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
  transportChipLabel,
  windowMessages,
} from "./model.js";

const CLEAR = "#00000000";

/** Quiet neutral chip for transport / actor / card labels (`TalkTo`, `Bot`, `Pi`). */
export function quietChip(t, K, label, { mono = false, font = null } = {}) {
  const txt = div().text_size(10).font_medium().text_color(t.muted).child(label);
  return h_flex()
    .h(17)
    .px(5)
    .flex_none()
    .items_center()
    .rounded(4)
    .bg(K.alpha(t.foreground, "0a"))
    .border_1()
    .border_color(K.alpha(t.foreground, "12"))
    .child(mono && font ? K.withMono(font, txt) : txt);
}

/** Quiet topic label rendered above a bubble body when a message carries a structured `[topic]` prefix (no status pills or divider bars). */
export function structuredHeaderStrip(t, font, K, parsed) {
  if (!parsed?.structured || !parsed.tag) return null;
  return h_flex()
    .w_full()
    .mb(4)
    .items_center()
    .child(K.withMono(font, div().text_size(10.5).text_color(t.dim).child(parsed.tag)));
}

/** Centered Quiet Dossier day divider with hairline rules. */
export function dayDivider(t, K, day, topSpace = false) {
  return h_flex()
    .w_full()
    .when(topSpace, (el) => el.mt(10))
    .my(6)
    .gap(10)
    .items_center()
    .child(div().h(1).flex_1().bg(K.alpha(t.border, "99")))
    .child(
      h_flex()
        .h(20)
        .px(8)
        .flex_none()
        .items_center()
        .rounded(999)
        .bg(K.alpha(t.foreground, "07"))
        .border_1()
        .border_color(K.alpha(t.foreground, "0d"))
        .child(div().text_size(10.5).font_medium().text_color(t.dim).child(day)),
    )
    .child(div().h(1).flex_1().bg(K.alpha(t.border, "99")));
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

  const renderText = (content, { size = 13, lineHeight = "21px", flex1 = false, color = t.foreground, semibold = false } = {}) => {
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
        .child(renderText(block.text, { size: 13, lineHeight: "21px", color: t.foreground, semibold: true }));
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
                  .text_size(12)
                  .line_height("19px")
                  .text_color(t.dim)
                  .child("•"),
              )
              .child(renderText(item, { size: 12, lineHeight: "19px", flex1: true, color: t.foreground })),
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
                    .text_size(11.5)
                    .line_height("19px")
                    .text_color(t.dim)
                    .child(`${item.num}.`),
                ),
              )
              .child(renderText(item.text, { size: 12, lineHeight: "19px", flex1: true, color: t.foreground })),
          ),
        );
    }
    return renderText(block.text, { size: 13, lineHeight: "21px", color: t.foreground });
  };

  const toggleId = expandKey ? `chats-expand-${expandKey.replace(/[^a-zA-Z0-9_-]/g, "_")}` : null;
  const toggleHot = toggleId && view.hot === toggleId;
  const moreHint = clipped.hiddenLines > 0
    ? `${clipped.totalLines} ${clipped.totalLines === 1 ? "line" : "lines"}`
    : `+${clipped.hiddenChars} chars`;
  const pillBg = expanded
    ? (toggleHot ? K.alpha(t.foreground, "16") : K.alpha(t.foreground, "0c"))
    : (toggleHot ? K.alpha(t.accent, "28") : K.alpha(t.accent, "16"));
  const pillBorder = expanded
    ? (toggleHot ? K.alpha(t.foreground, "28") : K.alpha(t.foreground, "16"))
    : (toggleHot ? K.alpha(t.accent, "5a") : K.alpha(t.accent, "36"));
  const pillFg = expanded ? (toggleHot ? t.foreground : t.muted) : t.accent;

  return v_flex()
    .w_full()
    .gap(10)
    .children(blocks.map(renderBlock))
    .when(clipped.truncated && Boolean(expandKey), (el) =>
      el.child(
        h_flex()
          .mt(2)
          .items_center()
          .child(
            h_flex()
              .id(toggleId)
              .h(26)
              .px(10)
              .gap(5)
              .flex_none()
              .items_center()
              .rounded(999)
              .bg(pillBg)
              .border_1()
              .border_color(pillBorder)
              .cursor_pointer()
              .role("button")
              .accessibility_label(expanded ? "Collapse message" : `Show full message (${moreHint})`)
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_hover((on, cx) => view.setHot(toggleId, on, cx))
              .on_click((_e, cx) => {
                cx.stop_propagation();
                view.toggleExpandMessage(expandKey, cx);
              })
              .child(
                svg(`${K.MOD}/icons/${expanded ? "chevron-up" : "chevron-down"}.svg`)
                  .size(12)
                  .flex_none()
                  .text_color(pillFg),
              )
              .child(
                div()
                  .text_size(11.5)
                  .font_medium()
                  .text_color(pillFg)
                  .child(expanded ? "Collapse" : `Show full message · ${moreHint}`),
              ),
          ),
      ),
    );
}

/** A remote actor has no harness we know: mark it with its initial inside a tinted rounded tile. */
export function actorBadge(t, font, K, name, size = 28, radius = 8) {
  const letter = (String(name || "?").trim().replace(/^[#@]/, "")[0] || "?").toUpperCase();
  const tone = t.ansi6 ?? t.accent;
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
          .text_size(size <= 18 ? 10 : size <= 24 ? 11.5 : 12.5)
          .font_semibold()
          .text_color(tone)
          .child(letter),
      ),
    );
}

export function channelBadge(t, K, size = 28, radius = 8) {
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

export function rowBadge(t, font, K, row, size = 28, radius = 8) {
  if (row.kind === "channel") return channelBadge(t, K, size, radius);
  if (row.kind === "dm") return actorBadge(t, font, K, row.title, size, radius);
  if (row.external) return K.programBadge(t, font, row.peer.peerProgram, row.peer.peerProgramObj, size, radius);
  return K.programBadge(t, font, row.peer?.peerProgram || row.me.programKey, row.peer?.peerProgramObj || row.me.program, size, radius);
}

/** Compact inline wake mark for list rows (`⚡ t204`). */
function wakeMark(t, font, K, label) {
  const tone = t.working ?? t.accent;
  return h_flex()
    .h(17)
    .px(5)
    .flex_none()
    .gap(3)
    .items_center()
    .rounded(999)
    .bg(K.alpha(tone, "16"))
    .border_1()
    .border_color(K.alpha(tone, "30"))
    .child(svg(`${K.MOD}/icons/zap.svg`).size(9.5).flex_none().text_color(tone))
    .child(K.withMono(font, div().text_size(10).font_medium().text_color(tone).child(label)));
}

/** Tinted wake receipt chip tucked beneath a message (`⚡ woke t204 · Shepherd · 20:06`). */
function wakeReceiptChip(view, t, font, K, w, id, alive) {
  const tone = alive ? (t.working ?? t.accent) : t.dim;
  const hot = alive && view.hot === id;
  return h_flex()
    .id(id)
    .h(22)
    .px(8)
    .gap(5)
    .flex_none()
    .items_center()
    .rounded(999)
    .bg(hot ? K.alpha(tone, "24") : K.alpha(tone, "14"))
    .border_1()
    .border_color(hot ? K.alpha(tone, "55") : K.alpha(tone, "30"))
    .when(alive, (el) =>
      el
        .cursor_pointer()
        .role("button")
        .accessibility_label(`Jump to ${w.address}`)
        .tooltip(`Jump to ${w.address} (⌘↵)`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_hover((on, cx) => view.setHot(id, on, cx))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          view.jumpTo(w.address, cx);
        }),
    )
    .child(svg(`${K.MOD}/icons/zap.svg`).size(10.5).flex_none().text_color(tone))
    .child(K.withMono(font, div().text_size(10.5).font_medium().text_color(tone).child(w.label)))
    .when(Boolean(w.at), (el) =>
      el.child(K.withMono(font, div().text_size(10).text_color(t.dim).child(formatClock(w.at)))),
    )
    .when(!alive, (el) => el.child(div().text_size(10).text_color(t.dim).child("closed")));
}

/**
 * List-view top bar: segmented pill switcher (`This agent` | `My Computer`) + focused agent label + `s` keycap.
 * Always has clean `px(12)` + `overflow_hidden()` so narrow/docked widths never clip on the left.
 */
export function scopeBar(view, t, font, K, scope, focusName) {
  const activeBg = t.raised ?? t.selected;
  return h_flex()
    .id("chats-scope-bar")
    .flex_none()
    .w_full()
    .h(42)
    .px(12)
    .gap(8)
    .items_center()
    .overflow_hidden()
    .bg(t.chrome)
    .border_b_1()
    .border_color(t.border)
    .child(
      h_flex()
        .flex_none()
        .p(2)
        .gap(2)
        .items_center()
        .rounded(8)
        .bg(K.alpha(t.foreground, "0a"))
        .border_1()
        .border_color(K.alpha(t.foreground, "0f"))
        .children(
          SCOPES.map((s) => {
            const active = s.id === scope;
            return h_flex()
              .id(`chats-scope-${s.id}`)
              .h(24)
              .px(9)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(6)
              .border_1()
              .border_color(active ? K.alpha(t.foreground, "16") : CLEAR)
              .bg(active ? activeBg : CLEAR)
              .when(!active, (el) => el.hover((st) => st.bg(K.alpha(t.foreground, "0a"))))
              .cursor_pointer()
              .role("tab")
              .accessibility_label(`Show ${s.label}`)
              .on_click((_e, cx) => view.setScope(s.id, cx))
              .child(
                div()
                  .text_size(11.5)
                  .when(active, (el) => el.font_medium())
                  .text_color(active ? t.foreground : t.muted)
                  .child(s.label),
              );
          }),
        ),
    )
    .when(scope !== SCOPE_COMPUTER && Boolean(focusName), (el) =>
      el.child(
        h_flex()
          .flex_1()
          .min_w(0)
          .items_center()
          .justify_end()
          .child(div().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.muted).child(focusName)),
      ),
    )
    .when(scope === SCOPE_COMPUTER || !focusName, (el) => el.child(div().flex_1().min_w(0)))
    .child(K.keycap("s", t, font));
}

/** Linear/Raycast-style inline filter pills with counts shown when non-zero. */
export function filterBar(view, t, font, K, sections) {
  return h_flex()
    .id("chats-filter-bar")
    .flex_none()
    .w_full()
    .px(12)
    .py(8)
    .gap(6)
    .items_center()
    .overflow_x_hidden()
    .bg(t.background)
    .border_b_1()
    .border_color(K.alpha(t.border, "80"))
    .children(
      FILTERS.map((f) => {
        const active = f.id === sections.filter;
        const n = sections.counts[f.id] || 0;
        return h_flex()
          .id(`chats-filter-${f.id}`)
          .h(24)
          .px(9)
          .gap(5)
          .flex_none()
          .items_center()
          .rounded(999)
          .border_1()
          .border_color(active ? K.alpha(t.accent, "4a") : K.alpha(t.foreground, "10"))
          .bg(active ? K.alpha(t.accent, "1f") : K.alpha(t.foreground, "07"))
          .when(!active, (el) => el.hover((st) => st.bg(K.alpha(t.foreground, "0f"))))
          .cursor_pointer()
          .role("button")
          .accessibility_label(`Filter ${f.label}`)
          .on_click((_e, cx) => view.setFilter(f.id, cx))
          .child(
            div()
              .text_size(11.5)
              .when(active, (el) => el.font_medium())
              .text_color(active ? t.foreground : n ? t.muted : t.dim)
              .child(f.label),
          )
          .when(n > 0, (el) =>
            el.child(
              K.withMono(
                font,
                div()
                  .text_size(10)
                  .font_medium()
                  .text_color(active ? t.accent : t.dim)
                  .child(String(n)),
              ),
            ),
          );
      }),
    );
}

export function sectionLabel(t, font, K, id, label, countText = null, { first = false, onClick = null, open = null } = {}) {
  return h_flex()
    .id(`chats-section-${id}`)
    .w_full()
    .h(26)
    .when(!first, (el) => el.mt(10))
    .when(first, (el) => el.mt(4))
    .px(8)
    .gap(6)
    .flex_none()
    .items_center()
    .when(Boolean(onClick), (el) => el.rounded(6).hover((s) => s.bg(K.alpha(t.foreground, "08"))).cursor_pointer().role("button").on_click(onClick))
    .child(div().text_size(10).font_semibold().text_color(t.dim).child(label))
    .when(Boolean(countText), (el) =>
      el.child(
        h_flex()
          .h(16)
          .px(5)
          .flex_none()
          .items_center()
          .rounded(999)
          .bg(K.alpha(t.foreground, "0a"))
          .child(K.withMono(font, div().text_size(9.5).text_color(t.dim).child(countText))),
      ),
    )
    .child(div().flex_1())
    .when(open !== null, (el) =>
      el.child(svg(`${K.MOD}/icons/${open ? "chevron-down" : "chevron-right"}.svg`).size(12).flex_none().text_color(t.dim)),
    );
}

function listRow(view, t, font, K, row, cursor, now, indent = false) {
  const active = row.threadId === cursor;
  const chip = transportChipLabel(row);
  const relTime = formatRelativeTime(row.lastAt, now);
  const prev = cleanPreviewMemo(row.preview);
  const titleText = indent ? (row.serverName || row.me?.name || row.title) : row.title;
  const subFallback = [boundaryLabel(row.boundary), row.serverName, row.kind === "channel" && row.memberCount ? `${row.memberCount} seen` : null]
    .filter(Boolean)
    .join(" · ");

  return h_flex()
    .id(`chats-urow-${row.threadId}`)
    .w_full()
    .flex_none()
    .px(8)
    .py(8)
    .gap(10)
    .items_center()
    .rounded(8)
    .border_1()
    .border_color(active ? K.alpha(t.accent, "40") : CLEAR)
    .bg(active ? t.selected : CLEAR)
    .when(!active, (el) => el.hover((s) => s.bg(K.alpha(t.foreground, "09"))))
    .cursor_pointer()
    .role("button")
    .accessibility_label(`Open ${row.title}`)
    .on_click((_e, cx) => view.openThread(row.threadId, cx))
    .child(
      indent
        ? h_flex()
            .w(28)
            .h(28)
            .flex_none()
            .items_center()
            .justify_center()
            .child(div().w(2).h(16).rounded(999).bg(K.alpha(t.foreground, "1a")))
        : rowBadge(t, font, K, row, 28, 8),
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
                .text_size(13)
                .when(active, (el) => el.font_semibold())
                .when(!active, (el) => el.font_medium())
                .text_color(indent ? t.muted : t.foreground)
                .child(titleText),
            )
            .when(!indent && Boolean(chip), (el) => el.child(quietChip(t, K, chip)))
            .when(indent && Boolean(row.via), (el) => el.child(quietChip(t, K, row.via, { mono: true, font })))
            .child(div().flex_1().min_w(4))
            .when(Boolean(relTime), (el) =>
              el.child(K.withMono(font, div().flex_none().text_size(10.5).text_color(t.dim).child(relTime))),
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
                .text_size(12)
                .text_color(t.dim)
                .child(prev.text || subFallback || `${row.count} messages`),
            )
            .when(Boolean(row.wake), (el) => el.child(wakeMark(t, font, K, row.wake.address))),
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
    items.push(sectionLabel(t, font, K, "channels", "CHANNELS", String(sections.channels.length), { first: !hadSection }));
    hadSection = true;
    for (const row of sections.channels) push(row);
  }
  if (sections.remote.length) {
    items.push(sectionLabel(t, font, K, "remote", "REMOTE ACTORS", String(sections.remote.length), { first: !hadSection }));
    hadSection = true;
    for (const group of sections.remote) {
      group.rows.forEach((row, i) => push(row, i > 0));
    }
  }
  const showLocal = localOpen || sections.filter === "local";
  if (sections.local.length) {
    const livePairCount = sections.local.filter((r) => r.me?.live && !r.peer?.exited).length;
    const localCountText = livePairCount === sections.local.length
      ? `${sections.local.length} live`
      : livePairCount > 0
        ? `${livePairCount} live · ${sections.local.length}`
        : String(sections.local.length);
    items.push(
      sectionLabel(t, font, K, "local", "LOCAL PAIRS", localCountText, {
        first: !hadSection,
        onClick: sections.filter === "local" ? null : (_e, cx) => view.toggleLocal(cx),
        open: sections.filter === "local" ? null : showLocal,
      }),
    );
    hadSection = true;
    if (showLocal) for (const row of sections.local) push(row);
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

export function computerEmpty(t, K, filter) {
  const filtered = filter && filter !== "all";
  return v_flex()
    .flex_1()
    .w_full()
    .px(24)
    .items_center()
    .justify_center()
    .child(
      v_flex()
        .w_full()
        .max_w(296)
        .px(20)
        .py(22)
        .gap(8)
        .items_center()
        .rounded(12)
        .bg(t.surface)
        .border_1()
        .border_color(K.alpha(t.border, "cc"))
        .child(
          h_flex()
            .size(38)
            .mb(2)
            .flex_none()
            .items_center()
            .justify_center()
            .rounded(10)
            .bg(K.alpha(t.foreground, "0a"))
            .border_1()
            .border_color(K.alpha(t.foreground, "14"))
            .child(svg(`${K.MOD}/icons/message-square.svg`).size(17).text_color(t.muted)),
        )
        .child(
          div()
            .text_size(13)
            .font_semibold()
            .text_color(t.foreground)
            .child(filtered ? "Nothing matches this filter" : "No conversations yet"),
        )
        .child(
          div()
            .text_center()
            .whitespace_normal()
            .text_size(12)
            .line_height("18px")
            .text_color(t.muted)
            .child(
              filtered
                ? "Press f to cycle filters, or switch back to All."
                : "TalkTo messages, bot reports, and live agent chats through hc send will appear here.",
            ),
        ),
    );
}

function headerIconBtn(view, t, K, { id, icon, label, active = false, text = null, onClick, tooltip = null }) {
  const hot = view.hot === id;
  const fg = active ? t.accent : hot ? t.foreground : t.muted;
  const bg = active ? K.alpha(t.accent, "20") : hot ? K.alpha(t.foreground, "12") : K.alpha(t.foreground, "08");
  const border = active ? K.alpha(t.accent, "4d") : hot ? K.alpha(t.foreground, "20") : K.alpha(t.foreground, "12");
  return h_flex()
    .id(id)
    .h(26)
    .when(Boolean(text), (el) => el.px(8).gap(5))
    .when(!text, (el) => el.w(26).justify_center())
    .flex_none()
    .items_center()
    .rounded(7)
    .bg(bg)
    .border_1()
    .border_color(border)
    .cursor_pointer()
    .role("button")
    .accessibility_label(label)
    .when(Boolean(tooltip || label), (el) => el.tooltip(tooltip || label))
    .on_hover((on, cx) => view.setHot(id, on, cx))
    .on_click((_e, cx) => {
      view.hot = null;
      onClick(cx);
    })
    .when(Boolean(icon), (el) => el.child(svg(`${K.MOD}/icons/${icon}.svg`).size(13).flex_none().text_color(fg)))
    .when(Boolean(text), (el) => el.child(div().text_size(11).font_medium().text_color(fg).child(text)));
}

function backButton(view, t, K, id, label, onClick) {
  const hot = view.hot === id;
  return h_flex()
    .id(id)
    .size(26)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(7)
    .bg(hot ? K.alpha(t.foreground, "12") : CLEAR)
    .border_1()
    .border_color(hot ? K.alpha(t.foreground, "18") : CLEAR)
    .cursor_pointer()
    .role("button")
    .accessibility_label(label)
    .tooltip(label)
    .on_hover((on, cx) => view.setHot(id, on, cx))
    .on_click((_e, cx) => {
      view.hot = null;
      onClick(cx);
    })
    .child(svg(`${K.MOD}/icons/chevron-left.svg`).size(15).text_color(hot ? t.foreground : t.muted));
}

/**
 * ONE unified, compact thread header (~48px) for every open conversation:
 * `< Back` + avatar/icon + bold title & single quiet metadata line + `i` inspector & `⌘↵` jump buttons.
 */
export function threadHeader(view, t, font, K, {
  mode,
  row = null,
  thread = null,
  me = null,
  peer = null,
  jump = null,
  live = null,
  hasMessages = false,
  onBack,
  onPeek = null,
}) {
  const meta = threadHeaderMeta({ mode, row, thread, me, peer, jump, live });
  const badge = mode === "remote" && row
    ? rowBadge(t, font, K, row, 26, 7)
    : K.programBadge(t, font, peer?.peerProgram || me?.programKey, peer?.peerProgramObj || me?.program, 26, 7);

  const titleEl = meta.pairTitle
    ? h_flex()
        .w_full()
        .min_w(0)
        .gap(5)
        .items_center()
        .child(div().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.muted).child(meta.pairTitle.left))
        .child(svg(`${K.MOD}/icons/arrow-left-right.svg`).size(11).flex_none().text_color(t.dim))
        .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(meta.pairTitle.right))
        .when(Boolean(meta.pairTitle.rightAddress), (el) =>
          el.child(quietChip(t, K, meta.pairTitle.rightAddress, { mono: true, font })),
        )
    : div()
        .w_full()
        .min_w(0)
        .truncate()
        .text_size(13)
        .font_semibold()
        .text_color(t.foreground)
        .child(meta.title);

  return h_flex()
    .id("chats-thread-header")
    .flex_none()
    .w_full()
    .h(48)
    .px(12)
    .gap(8)
    .items_center()
    .overflow_hidden()
    .bg(t.chrome)
    .border_b_1()
    .border_color(t.border)
    .child(backButton(view, t, K, "chats-thread-back", "Back to chats (Esc)", onBack))
    .child(badge)
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(1)
        .child(titleEl)
        .when(Boolean(meta.subtitle), (el) =>
          el.child(div().w_full().min_w(0).truncate().text_size(11).text_color(t.dim).child(meta.subtitle)),
        ),
    )
    .child(
      h_flex()
        .flex_none()
        .gap(5)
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
              label: "Provenance inspector (i)",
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
              text: "⌘↵",
              label: `Jump to ${meta.jumpAddress} (⌘↵)`,
              tooltip: `Jump to ${meta.jumpAddress} (⌘↵)`,
              onClick: (cx) => view.jumpTo(meta.jumpAddress, cx),
            }),
          ),
        ),
    );
}

/**
 * Remote conversation stream (TalkTo channels & DMs) rendered in Quiet Dossier cards:
 * burst-grouped, top-aligned avatars, structured status/tag parsing, @mention highlighting,
 * expandable long bodies, and clickable wake receipt chips.
 */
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
          h_flex()
            .id("chats-remote-earlier")
            .h(26)
            .px(11)
            .items_center()
            .rounded(999)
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
              view.msgWindow += DEFAULT_MSG_WINDOW;
              cx.notify();
            })
            .child(`Show ${Math.min(hiddenCount, DEFAULT_MSG_WINDOW)} earlier (${hiddenCount} hidden)`),
        ),
    );
  }

  annotated.forEach(({ message: m, day, dayBreak, sameAsPrev }, i) => {
    if (dayBreak) items.push(dayDivider(t, K, day, i > 0));

    const selected = Boolean(view.selMsgId) && m.id === selectedId;
    const outbound = Boolean(m.outbound);
    const rightSide = !isChannel && outbound;
    const name = m.fromName || (outbound ? thread?.selfName : null) || m.from || "unknown";
    const mv = messageView(m);
    const parsed = mv.parsed;
    const bodyText = mv.bodyText;
    const headerStrip = structuredHeaderStrip(t, font, K, parsed, name);
    const expandKey = `${thread?.id || "remote"}:${m.id || i}:${i}`;
    if (mv.clip.truncated) expandKeys.set(m.id, expandKey);
    const via = m.via
      ? [`via ${m.via.address}`, m.via.name, m.sequence !== null && m.sequence !== undefined ? `seq ${m.sequence}` : null].filter(Boolean).join(" · ")
      : null;

    const cardBg = outbound ? K.alpha(t.accent, "14") : t.surface;
    const cardBorder = selected
      ? K.alpha(t.accent, "88")
      : outbound
        ? K.alpha(t.accent, "32")
        : K.alpha(t.foreground, "14");

    const avatarSlot = sameAsPrev
      ? div().w(24).h(24).flex_none()
      : actorBadge(t, font, K, name, 24, 7);

    const metaRow = !sameAsPrev
      ? h_flex()
          .w_full()
          .px(2)
          .gap(6)
          .items_center()
          .when(rightSide, (el) => el.justify_end())
          .child(
            div()
              .max_w(190)
              .truncate()
              .text_size(11.5)
              .font_semibold()
              .text_color(outbound ? t.accent : t.foreground)
              .child(name),
          )
          .when(Boolean(m.fromAgentType), (x) =>
            x.child(div().flex_none().text_size(10.5).text_color(t.dim).child(m.fromAgentType)),
          )
          .when(Boolean(m.isUrgent), (x) =>
            x.child(div().flex_none().text_size(10.5).font_medium().text_color(t.blocked ?? t.ansi1 ?? t.muted).child("urgent")),
          )
          .child(K.withMono(font, div().flex_none().text_size(10.5).text_color(t.dim).child(formatClock(m.ts))))
      : null;

    const card = v_flex()
      .id(`chats-rmsg-${i}`)
      .max_w_full()
      .px(16)
      .py(13)
      .rounded(12)
      .bg(cardBg)
      .border_1()
      .border_color(cardBorder)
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
        el.child(div().mt(6).text_size(10.5).text_color(t.dim).child("First line only · held summary")),
      );

    const hasReceipts = m.wakes.length > 0 || m.confirms.length > 0 || Boolean(via);
    const receiptsCol = hasReceipts
      ? v_flex()
          .mt(4)
          .gap(4)
          .when(rightSide, (el) => el.items_end())
          .when(!rightSide, (el) => el.items_start())
          .when(m.wakes.length > 0, (el) =>
            el.child(
              h_flex()
                .flex_wrap()
                .gap(5)
                .when(rightSide, (x) => x.justify_end())
                .children(
                  m.wakes.map((w, j) => {
                    const alive = Boolean(w.address && live.has(w.address));
                    return wakeReceiptChip(view, t, font, K, w, `chats-wake-${i}-${j}`, alive);
                  }),
                ),
            ),
          )
          .when(Boolean(via), (el) =>
            el.child(K.withMono(font, div().px(2).text_size(10.5).text_color(t.dim).child(via))),
          )
          .when(m.confirms.length > 0, (el) =>
            el.child(
              K.withMono(
                font,
                div().px(2).text_size(10.5).text_color(t.dim).child(`confirmed by ${m.confirms.map((c) => c.name || c.by).join(", ")}`),
              ),
            ),
          )
      : null;

    const col = v_flex()
      .min_w(0)
      .max_w(640)
      .when(isChannel, (el) => el.flex_1())
      .gap(4)
      .when(rightSide, (el) => el.items_end())
      .when(!rightSide, (el) => el.items_start())
      .when(Boolean(metaRow), (el) => el.child(metaRow))
      .child(card)
      .when(Boolean(receiptsCol), (el) => el.child(receiptsCol));

    msgIndex.set(m.id, items.length);
    items.push(
      h_flex()
        .w_full()
        .when(!sameAsPrev && i > 0 && !dayBreak, (el) => el.mt(14))
        .when(sameAsPrev, (el) => el.mt(6))
        .when(!isChannel && rightSide, (el) => el.pl(28).justify_end())
        .when(!isChannel && !rightSide, (el) => el.pr(28).justify_start())
        .when(isChannel, (el) => el.justify_start())
        .gap(10)
        .items_start()
        .when(!rightSide, (el) => el.child(avatarSlot).child(col))
        .when(rightSide, (el) => el.child(col).child(avatarSlot)),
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
    .px(12)
    .py(10)
    .overflow_y_scrollbar()
    .track_scroll(view.scroll)
    .children(items);
}

/** Quiet Dossier Provenance Inspector: crisp label/value card + close `×` button. */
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
    ...(file ? [{ id: "file", label: "raw event", value: file, onClick: () => view.openInFiles(file) }] : []),
  ];

  const closeId = "chats-prov-close";
  const closeHot = view.hot === closeId;

  return v_flex()
    .id("chats-inspector")
    .flex_1()
    .min_h(0)
    .w_full()
    .bg(t.background)
    .child(
      h_flex()
        .flex_none()
        .w_full()
        .h(38)
        .px(12)
        .gap(8)
        .items_center()
        .border_b_1()
        .border_color(K.alpha(t.border, "99"))
        .child(svg(`${K.MOD}/icons/info.svg`).size(13).flex_none().text_color(t.accent))
        .child(div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child("Provenance"))
        .child(
          K.withMono(
            font,
            div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(message.id || ""),
          ),
        )
        .child(
          h_flex()
            .id(closeId)
            .size(24)
            .flex_none()
            .items_center()
            .justify_center()
            .rounded(6)
            .bg(closeHot ? K.alpha(t.foreground, "12") : CLEAR)
            .cursor_pointer()
            .role("button")
            .accessibility_label("Close provenance inspector")
            .tooltip("Close (i / Esc)")
            .on_hover((on, cx) => view.setHot(closeId, on, cx))
            .on_click((_e, cx) => {
              view.hot = null;
              view.closeInspector(cx);
            })
            .child(svg(`${K.MOD}/icons/x.svg`).size(13).text_color(closeHot ? t.foreground : t.muted)),
        ),
    )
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
            .rounded(10)
            .bg(t.surface)
            .border_1()
            .border_color(K.alpha(t.foreground, "14"))
            .overflow_hidden()
            .children(
              allRows.map((r, idx) =>
                h_flex()
                  .id(`chats-prov-${r.id}`)
                  .w_full()
                  .px(12)
                  .py(8)
                  .gap(10)
                  .items_start()
                  .when(idx > 0, (el) => el.border_t_1().border_color(K.alpha(t.border, "80")))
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
                      .text_size(11)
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
                        .text_size(11.5)
                        .line_height("17px")
                        .text_color(r.onClick ? t.accent : t.foreground)
                        .child(String(r.value)),
                    ),
                  )
                  .when(Boolean(r.onClick), (el) =>
                    el.child(svg(`${K.MOD}/icons/external-link.svg`).size(11).mt(2).flex_none().text_color(t.accent)),
                  ),
              ),
            ),
        )
        .when(Boolean(message.text), (el) =>
          el.child(
            v_flex()
              .w_full()
              .px(12)
              .py(10)
              .gap(6)
              .rounded(10)
              .bg(t.surface)
              .border_1()
              .border_color(K.alpha(t.foreground, "14"))
              .child(div().text_size(10.5).font_semibold().text_color(t.dim).child("RAW MESSAGE"))
              .child(
                div()
                  .w_full()
                  .whitespace_normal()
                  .text_size(12)
                  .line_height("18px")
                  .text_color(t.muted)
                  .child(message.text),
              ),
          ),
        ),
    );
}

/** Cohesive hairline-separated footer bar: contextual keycaps left, optional muted status note right. */
export function footer(t, font, K, hints, note = null) {
  return h_flex()
    .id("chats-footer")
    .flex_none()
    .w_full()
    .h(30)
    .px(12)
    .gap(10)
    .items_center()
    .overflow_hidden()
    .bg(t.chrome)
    .border_t_1()
    .border_color(t.border)
    .children(
      hints.map(([key, label]) =>
        h_flex()
          .flex_none()
          .gap(4)
          .items_center()
          .child(K.keycap(key, t, font))
          .child(div().text_size(11).text_color(t.dim).child(label)),
      ),
    )
    .child(div().flex_1().min_w(4))
    .when(Boolean(note), (el) =>
      el.child(
        div()
          .min_w(0)
          .truncate()
          .text_size(10.5)
          .text_color(t.dim)
          .child(note),
      ),
    );
}
