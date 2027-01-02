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
import { badge, blank, chip, count, sectionHead, sectionLabel as groupLabel, segmented } from "./ui/parts.js";
import { button } from "./ui/button.js";
import { RADIUS, ROW, TEXT } from "./ui/tokens.js";

const CLEAR = "#00000000";

/** Quiet neutral tag for transport / actor / card labels (`TalkTo`, `Bot`, `Pi`). */
export const quietChip = (t, label, { mono = false } = {}) => badge(t, undefined, label, { ink: t.muted, mono });

/** Quiet topic label rendered above a bubble body when a message carries a structured `[topic]` prefix (no status pills or divider bars). */
export function structuredHeaderStrip(t, font, K, parsed) {
  if (!parsed?.structured || !parsed.tag) return null;
  return h_flex()
    .w_full()
    .mb(4)
    .items_center()
    .child(K.withMono(font, div().text_size(TEXT.label).text_color(t.dim).child(parsed.tag)));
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
    .child(badge(t, undefined, day))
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
  const moreHint = clipped.hiddenLines > 0
    ? `${clipped.totalLines} ${clipped.totalLines === 1 ? "line" : "lines"}`
    : `+${clipped.hiddenChars} chars`;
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
            K.stop(
              view,
              t,
              toggleId,
              chip(t, toggleId, expanded ? "Collapse" : `Show full message · ${moreHint}`, (cx) => view.toggleExpandMessage(expandKey, cx), {
                color: expanded ? undefined : t.accent,
                mono: false,
                icon: `${K.MOD}/icons/${expanded ? "chevron-up" : "chevron-down"}.svg`,
              }).accessibility_label(expanded ? "Collapse message" : `Show full message (${moreHint})`),
              RADIUS.sm,
              {
                act: (cx) => {
                  view.toggleExpandMessage(expandKey, cx);
                  view.focusStop?.(toggleId, cx);
                },
              },
            ),
          ),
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
  return K.programBadge(t, font, row.peer?.peerProgram || row.me.programKey, row.peer?.peerProgramObj || row.me.program, size, radius);
}

/** Compact inline wake mark for list rows (`⚡ t204`). */
const wakeMark = (t, K, label) => badge(t, undefined, label, { color: t.working ?? t.accent, mono: true, icon: `${K.MOD}/icons/zap.svg` });

/** Tinted wake receipt chip tucked beneath a message (`⚡ woke t204 · Shepherd · 20:06`). */
function wakeReceiptChip(view, t, font, K, w, id, alive) {
  const icon = `${K.MOD}/icons/zap.svg`;
  const mark = alive
    ? chip(t, id, w.label, (cx) => view.jumpTo(w.address, cx), { color: t.working ?? t.accent, icon })
        .accessibility_label(`Jump to ${w.address}`)
        .tooltip(`Jump to ${w.address} (⌘↵)`)
    : badge(t, id, w.label, { size: "md", mono: true, icon });
  const out = mark
    .when(Boolean(w.at), (el) =>
      el.child(K.withMono(font, div().flex_none().text_size(TEXT.micro).text_color(t.dim).child(formatClock(w.at)))),
    )
    .when(!alive, (el) => el.child(div().text_size(TEXT.micro).text_color(t.dim).child("closed")));
  return alive ? K.stop(view, t, id, out, RADIUS.sm, { act: (cx) => view.jumpTo(w.address, cx) }) : out;
}

/**
 * List-view top bar: segmented switcher (`This agent` | `My Computer`) + focused agent label + `s` keycap.
 * Always has clean `px(12)` + `overflow_hidden()` so narrow/docked widths never clip on the left.
 */
export function scopeBar(view, t, font, K, scope, focusName) {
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
      segmented(t, "chats-scope", {
        items: SCOPES.map((s) => ({ key: s.id, label: s.label })),
        value: scope,
        pick: (id, cx) => view.setScope(id, cx),
        cellId: (id) => `chats-scope-${id}`,
        wrap: (cell, s) =>
          K.stop(view, t, `chats-scope-${s.key}`, cell.cursor_pointer(), RADIUS.md, {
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
    )
    .when(scope !== SCOPE_COMPUTER && Boolean(focusName), (el) =>
      el.child(
        h_flex()
          .flex_1()
          .min_w(0)
          .items_center()
          .justify_end()
          .child(div().min_w(0).truncate().text_size(TEXT.body).font_medium().text_color(t.muted).child(focusName)),
      ),
    )
    .when(scope === SCOPE_COMPUTER || !focusName, (el) => el.child(div().flex_1().min_w(0)))
    .child(K.keycap("s", t, font));
}

/** Inline filter chips with counts shown when non-zero. */
export function filterBar(view, t, K, sections) {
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
        // A chip keeps its press to itself, so it takes the keyboard for the list as a press anywhere else in Chats does.
        const pick = (cx) => {
          view.kbFocus = false;
          view.listFocus.focus();
          view.setFilter(f.id, cx);
        };
        const chipEl = chip(t, `chats-filter-${f.id}`, f.label, pick, { color: active ? t.accent : n ? undefined : t.dim, mono: false })
          .accessibility_label(`Filter ${f.label}`)
          .when(active, (el) => el.font_medium())
          .when(n > 0, (el) => el.child(count(t, n).when(active, (c) => c.text_color(t.accent))));
        return K.stop(view, t, `chats-filter-${f.id}`, chipEl, RADIUS.sm, {
          selected: active,
          act: (cx) => {
            view.setFilter(f.id, cx);
            view.focusStop?.(`chats-filter-${f.id}`, cx);
          },
        });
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
    .when(Boolean(countText), (x) => x.child(count(t, countText)));
  if (!onClick || !view) return el;
  const ariaLabel = open === null ? label : `${label}, ${open ? "expanded" : "collapsed"}`;
  return K.stop(view, t, secId, el, RADIUS.md, { label: ariaLabel, act: (cx) => onClick(cx) });
}

function listRow(view, t, font, K, row, cursor, now, indent = false) {
  const active = row.threadId === cursor;
  const rowId = `chats-urow-${row.threadId}`;
  const rootRing = Boolean(active && view.kbFocus && view.listFocus?.is_focused?.());
  const chip = transportChipLabel(row);
  const relTime = formatRelativeTime(row.lastAt, now);
  const prev = cleanPreviewMemo(row.preview);
  const titleText = indent ? (row.serverName || row.me?.name || row.title) : row.title;
  const subFallback = [boundaryLabel(row.boundary), row.serverName, row.kind === "channel" && row.memberCount ? `${row.memberCount} seen` : null]
    .filter(Boolean)
    .join(" · ");

  const el = h_flex()
    .id(rowId)
    .w_full()
    .flex_none()
    .px(8)
    .py(8)
    .gap(10)
    .items_center()
    .rounded(RADIUS.lg)
    .border_1()
    .border_color(active ? K.alpha(t.accent, "40") : CLEAR)
    .bg(active ? t.selected : CLEAR)
    .when(!active, (x) => x.hover((s) => s.bg(K.alpha(t.foreground, "09"))))
    .cursor_pointer()
    .role("button")
    .accessibility_label(`Open ${row.title}`)
    .when(rootRing, (x) => x.aria_active_descendant())
    .on_click((_e, cx) => view.openThread(row.threadId, cx))
    .child(
      indent
        ? h_flex()
            .w(28)
            .h(28)
            .flex_none()
            .items_center()
            .justify_center()
            .child(div().w(2).h(16).rounded_full().bg(K.alpha(t.foreground, "1a")))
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
                .when(active, (x) => x.font_semibold())
                .when(!active, (x) => x.font_medium())
                .text_color(indent ? t.muted : t.foreground)
                .child(titleText),
            )
            .when(!indent && Boolean(chip), (x) => x.child(quietChip(t, chip)))
            .when(indent && Boolean(row.via), (x) => x.child(quietChip(t, row.via, { mono: true })))
            .child(div().flex_1().min_w(4))
            .when(Boolean(relTime), (x) =>
              x.child(K.withMono(font, div().flex_none().text_size(TEXT.label).text_color(t.dim).child(relTime))),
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
                .child(prev.text || subFallback || `${row.count} messages`),
            )
            .when(Boolean(row.wake), (x) => x.child(wakeMark(t, K, row.wake.address))),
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
    items.push(sectionLabel(t, K, "channels", "CHANNELS", String(sections.channels.length), { first: !hadSection }));
    hadSection = true;
    for (const row of sections.channels) push(row);
  }
  if (sections.remote.length) {
    items.push(sectionLabel(t, K, "remote", "REMOTE ACTORS", String(sections.remote.length), { first: !hadSection }));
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
    if (sections.filter !== "local") view.stopScrollIndex?.set("chats-section-local", items.length);
    items.push(
      sectionLabel(t, K, "local", "LOCAL PAIRS", localCountText, {
        first: !hadSection,
        onClick: sections.filter === "local" ? null : (cx) => view.toggleLocal(cx),
        open: sections.filter === "local" ? null : showLocal,
        view,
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
  return blank(t, "chats-list-empty", {
    icon: `${K.MOD}/icons/message-square.svg`,
    title: filtered ? "Nothing matches this filter" : "No conversations yet",
    hint: filtered
      ? "Press f to cycle filters, or switch back to All."
      : "TalkTo messages, bot reports, and live agent chats through hc send will appear here.",
  }).flex_1().min_h(0);
}

/** A 24px header button. Its press still reaches the root, which takes the keyboard. */
function headerIconBtn(view, t, K, { id, icon, label, active = false, text = null, onClick, tooltip = label }) {
  const act = (cx) => {
    view.hot = null;
    onClick(cx);
  };
  const el = button(t, id, {
    icon: `${K.MOD}/icons/${icon}.svg`,
    text: text ?? undefined,
    label,
    on: active,
    color: active ? t.accent : undefined,
    hot: view.hot === id,
  })
    .cursor_pointer()
    .tooltip(tooltip)
    .on_hover((on, cx) => view.setHot(id, on, cx))
    .on_click((_e, cx) => act(cx));
  return K.stop(view, t, id, el, RADIUS.lg, { act });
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
    ? rowBadge(t, font, K, row, ROW.sm, RADIUS.md)
    : K.programBadge(t, font, peer?.peerProgram || me?.programKey, peer?.peerProgramObj || me?.program, ROW.sm, RADIUS.md);

  const titleEl = meta.pairTitle
    ? h_flex()
        .w_full()
        .min_w(0)
        .gap(5)
        .items_center()
        .child(div().min_w(0).truncate().text_size(TEXT.title).font_medium().text_color(t.muted).child(meta.pairTitle.left))
        .child(svg(`${K.MOD}/icons/arrow-left-right.svg`).size(11).flex_none().text_color(t.dim))
        .child(div().min_w(0).truncate().text_size(TEXT.title).font_semibold().text_color(t.foreground).child(meta.pairTitle.right))
        .when(Boolean(meta.pairTitle.rightAddress), (el) =>
          el.child(quietChip(t, meta.pairTitle.rightAddress, { mono: true })),
        )
    : div()
        .w_full()
        .min_w(0)
        .truncate()
        .text_size(TEXT.title)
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
    .child(headerIconBtn(view, t, K, { id: "chats-thread-back", icon: "chevron-left", label: "Back to chats (Esc)", onClick: onBack }))
    .child(badge)
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(1)
        .child(titleEl)
        .when(Boolean(meta.subtitle), (el) =>
          el.child(div().w_full().min_w(0).truncate().text_size(TEXT.label).text_color(t.dim).child(meta.subtitle)),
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
              text: `Show ${Math.min(hiddenCount, DEFAULT_MSG_WINDOW)} earlier (${hiddenCount} hidden)`,
              act: loadMore,
            }),
            RADIUS.lg,
            { act: loadMore },
          ),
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
      : actorBadge(t, font, K, name, ROW.sm, RADIUS.md);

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
              .text_size(TEXT.body)
              .font_semibold()
              .text_color(outbound ? t.accent : t.foreground)
              .child(name),
          )
          .when(Boolean(m.fromAgentType), (x) =>
            x.child(div().flex_none().text_size(TEXT.label).text_color(t.dim).child(m.fromAgentType)),
          )
          .when(Boolean(m.isUrgent), (x) =>
            x.child(div().flex_none().text_size(TEXT.label).font_medium().text_color(t.blocked ?? t.ansi1 ?? t.muted).child("urgent")),
          )
          .child(K.withMono(font, div().flex_none().text_size(TEXT.label).text_color(t.dim).child(formatClock(m.ts))))
      : null;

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
      .px(16)
      .py(13)
      .rounded(RADIUS.lg)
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
        el.child(div().mt(6).text_size(TEXT.label).text_color(t.dim).child("First line only · held summary")),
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
            el.child(K.withMono(font, div().px(2).text_size(TEXT.label).text_color(t.dim).child(via))),
          )
          .when(m.confirms.length > 0, (el) =>
            el.child(
              K.withMono(
                font,
                div().px(2).text_size(TEXT.label).text_color(t.dim).child(`confirmed by ${m.confirms.map((c) => c.name || c.by).join(", ")}`),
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
      ariaLabel: r.terminal && live.has(r.terminal) ? `Jump to ${r.label} ${r.terminal}` : null,
      act: r.terminal && live.has(r.terminal) ? (cx) => view.jumpTo(r.terminal, cx) : null,
    })),
    ...(file ? [{ id: "file", label: "raw event", value: file, ariaLabel: `Open raw event file ${file}`, act: () => view.openInFiles(file) }] : []),
  ];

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
        .child(div().flex_none().text_size(TEXT.body).font_semibold().text_color(t.foreground).child("Provenance"))
        .child(
          K.withMono(
            font,
            div().flex_1().min_w(0).truncate().text_size(TEXT.label).text_color(t.dim).child(message.id || ""),
          ),
        )
        .child(
          headerIconBtn(view, t, K, { id: "chats-prov-close", icon: "x", label: "Close provenance inspector", tooltip: "Close (i / Esc)", onClick: (cx) => view.closeInspector(cx) }),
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
            .rounded(RADIUS.lg)
            .bg(t.surface)
            .border_1()
            .border_color(K.alpha(t.foreground, "14"))
            .overflow_hidden()
            .children(
              allRows.map((r, idx) => {
                const rowId = `chats-prov-${r.id}`;
                const rowEl = h_flex()
                  .id(rowId)
                  .w_full()
                  .px(12)
                  .py(8)
                  .gap(10)
                  .items_start()
                  .when(idx > 0, (el) => el.border_t_1().border_color(K.alpha(t.border, "80")))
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
                  )
                  .when(Boolean(r.act), (el) =>
                    el.child(svg(`${K.MOD}/icons/external-link.svg`).size(11).mt(2).flex_none().text_color(t.accent)),
                  );
                return r.act ? K.stop(view, t, rowId, rowEl, RADIUS.sm, { role: "button", label: r.ariaLabel, act: r.act }) : rowEl;
              }),
            ),
        )
        .when(Boolean(message.text), (el) =>
          el.child(
            v_flex()
              .w_full()
              .px(12)
              .py(10)
              .gap(6)
              .rounded(RADIUS.lg)
              .bg(t.surface)
              .border_1()
              .border_color(K.alpha(t.foreground, "14"))
              .child(groupLabel(t, "RAW MESSAGE"))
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
          .child(div().text_size(TEXT.label).text_color(t.dim).child(label)),
      ),
    )
    .child(div().flex_1().min_w(4))
    .when(Boolean(note), (el) =>
      el.child(
        div()
          .min_w(0)
          .truncate()
          .text_size(TEXT.label)
          .text_color(t.dim)
          .child(note),
      ),
    );
}
