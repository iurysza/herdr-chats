// The unified half of Chats: the scope switch, the "My Computer" list (channels, remote actors,
// local pairs), the remote thread transcript with wake receipts, and the provenance inspector.
// Drawing only: every rule lives in model.js. `view` is the Chats instance, `K` its shared helpers.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  DEFAULT_MSG_WINDOW,
  FILTERS,
  SCOPES,
  SCOPE_COMPUTER,
  boundaryLabel,
  dayBounds,
  formatClock,
  formatDayFast,
  mentionBlocks,
  provenanceRows,
  rawEventFile,
  windowMessages,
} from "./model.js";

const CLEAR = "#00000000";

/** A remote actor has no harness we know: mark it with its initial instead of guessing an icon. */
function actorBadge(t, font, K, name, size = 18, radius = 5) {
  const letter = (String(name || "?").trim().replace(/^[#@]/, "")[0] || "?").toUpperCase();
  const tone = t.ansi6 ?? t.accent;
  return h_flex()
    .size(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(radius)
    .bg(K.alpha(tone, "1f"))
    .child(K.withMono(font, div().text_size(size <= 16 ? 9.5 : 10.5).font_semibold().text_color(tone).child(letter)));
}

function channelBadge(t, K, size = 18, radius = 5) {
  return h_flex()
    .size(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(radius)
    .bg(K.alpha(t.foreground, "0c"))
    .child(svg(`${K.MOD}/icons/hash.svg`).size(size - 6).text_color(t.muted));
}

function rowBadge(t, font, K, row, size = 18, radius = 5) {
  if (row.kind === "channel") return channelBadge(t, K, size, radius);
  if (row.kind === "dm") return actorBadge(t, font, K, row.title, size, radius);
  if (row.external) return K.programBadge(t, font, row.peer.peerProgram, row.peer.peerProgramObj, size, radius);
  return K.programBadge(t, font, row.me.programKey, row.me.program, size, radius);
}

/** `⚡ t204`: a local terminal this conversation woke. Text and icon only, no fill. */
function wakeMark(t, font, K, label) {
  const tone = t.working ?? t.accent;
  return h_flex()
    .flex_none()
    .gap(3)
    .items_center()
    .child(svg(`${K.MOD}/icons/zap.svg`).size(10).flex_none().text_color(tone))
    .child(K.withMono(font, div().text_size(10.5).text_color(tone).child(label)));
}

export function scopeBar(view, t, font, K, scope, focusName) {
  return h_flex()
    .flex_none()
    .w_full()
    .h(34)
    .px(12)
    .gap(16)
    .items_center()
    .bg(t.chrome)
    .border_b_1()
    .border_color(t.border)
    .children(
      SCOPES.map((s) => {
        const active = s.id === scope;
        return h_flex()
          .id(`chats-scope-${s.id}`)
          .h(34)
          .flex_none()
          .items_center()
          .border_b_2()
          .border_color(active ? t.accent : CLEAR)
          .cursor_pointer()
          .role("button")
          .accessibility_label(`Show ${s.label}`)
          .on_click((_e, cx) => view.setScope(s.id, cx))
          .child(
            div()
              .text_size(12)
              .when(active, (el) => el.font_medium())
              .text_color(active ? t.foreground : t.muted)
              .child(s.label),
          );
      }),
    )
    .child(div().flex_1())
    .when(scope !== SCOPE_COMPUTER && Boolean(focusName), (el) =>
      el.child(div().max_w(150).truncate().text_size(11).text_color(t.dim).child(focusName)),
    )
    .child(K.keycap("s", t, font));
}

export function filterBar(view, t, font, K, sections) {
  return h_flex()
    .flex_none()
    .w_full()
    .h(28)
    .px(12)
    .gap(12)
    .items_center()
    .overflow_x_hidden()
    .border_b_1()
    .border_color(t.border)
    .children(
      FILTERS.map((f) => {
        const active = f.id === sections.filter;
        const n = sections.counts[f.id] || 0;
        return h_flex()
          .id(`chats-filter-${f.id}`)
          .flex_none()
          .gap(4)
          .items_center()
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
          .child(K.withMono(font, div().text_size(10.5).text_color(active ? t.muted : t.dim).child(String(n))));
      }),
    );
}

function sectionLabel(t, font, K, id, label, right = null, onClick = null, open = null) {
  return h_flex()
    .id(`chats-section-${id}`)
    .w_full()
    .h(26)
    .mt(6)
    .px(10)
    .gap(6)
    .flex_none()
    .items_center()
    .when(Boolean(onClick), (el) => el.cursor_pointer().role("button").on_click(onClick))
    .child(div().text_size(10.5).font_medium().text_color(t.dim).child(label))
    .child(div().flex_1())
    .when(Boolean(right), (el) => el.child(K.withMono(font, div().text_size(10.5).text_color(t.dim).child(right))))
    .when(open !== null, (el) =>
      el.child(svg(`${K.MOD}/icons/${open ? "chevron-down" : "chevron-right"}.svg`).size(11).flex_none().text_color(t.dim)),
    );
}

function listRow(view, t, font, K, row, cursor, indent = false) {
  const active = row.threadId === cursor;
  const strong = active || row.unread;
  const trace = [boundaryLabel(row.boundary), row.serverName, row.kind === "channel" && row.memberCount ? `${row.memberCount} seen` : null]
    .filter(Boolean)
    .join(" · ");
  return v_flex()
    .id(`chats-urow-${row.threadId}`)
    .w_full()
    .flex_none()
    .px(10)
    .py(7)
    .gap(3)
    .rounded(6)
    .bg(active ? t.selected : CLEAR)
    .when(!active, (el) => el.hover((s) => s.bg(t.hover)))
    .cursor_pointer()
    .role("button")
    .accessibility_label(`Open ${row.title}`)
    .on_click((_e, cx) => view.openThread(row.threadId, cx))
    .child(
      h_flex()
        .w_full()
        .gap(8)
        .items_center()
        .child(indent ? div().w(18).flex_none() : rowBadge(t, font, K, row))
        .child(
          div()
            .flex_none()
            .max_w(indent ? 96 : 168)
            .truncate()
            .text_size(13)
            .when(strong, (el) => el.font_medium())
            .text_color(indent ? t.muted : t.foreground)
            // Under its actor, a row is told apart by where it lives: the server, or the bridge terminal.
            .child(indent ? (row.serverName || row.me?.name || row.title) : row.title),
        )
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(row.unread ? t.muted : t.dim).child(row.preview || ""))
        .child(K.withMono(font, div().flex_none().text_size(11).text_color(t.dim).child(formatClock(row.lastAt)))),
    )
    .child(
      h_flex()
        .w_full()
        .pl(26)
        .gap(8)
        .items_center()
        .child(K.withMono(font, div().flex_none().text_size(10.5).text_color(t.dim).child(trace)))
        .when(Boolean(row.wake), (el) => el.child(wakeMark(t, font, K, row.wake.address)))
        .when(!row.wake && Boolean(row.via), (el) =>
          el.child(K.withMono(font, div().flex_none().text_size(10.5).text_color(t.dim).child(`via ${row.via}`))),
        )
        .child(div().flex_1())
        .child(K.withMono(font, div().flex_none().text_size(10.5).text_color(row.unread ? t.accent : t.dim).child(String(row.count))))
        .when(row.unread, (el) => el.child(div().size(6).flex_none().rounded(999).bg(t.accent))),
    );
}

/** The My Computer list. Every row and label is a direct child, so `rowIndex` can drive scroll_to_item. */
export function computerList(view, t, font, K, sections, localOpen) {
  const items = [];
  const rowIndex = new Map();
  const push = (row, indent = false) => {
    rowIndex.set(row.threadId, items.length);
    items.push(listRow(view, t, font, K, row, view.cursorId, indent));
  };

  if (sections.channels.length) {
    items.push(sectionLabel(t, font, K, "channels", "CHANNELS", String(sections.channels.length)));
    for (const row of sections.channels) push(row);
  }
  if (sections.remote.length) {
    items.push(sectionLabel(t, font, K, "remote", "REMOTE", String(sections.remote.length)));
    for (const group of sections.remote) {
      // One actor can reach this Mac through several conversations: the first row names it, the rest hang under it.
      group.rows.forEach((row, i) => push(row, i > 0));
    }
  }
  const showLocal = localOpen || sections.filter === "local";
  if (sections.local.length) {
    items.push(
      sectionLabel(
        t,
        font,
        K,
        "local",
        "LOCAL",
        `${sections.local.length} live`,
        sections.filter === "local" ? null : (_e, cx) => view.toggleLocal(cx),
        sections.filter === "local" ? null : showLocal,
      ),
    );
    if (showLocal) for (const row of sections.local) push(row);
  }
  view.listRowIndex = rowIndex;

  return v_flex()
    .id("chats-unified-list")
    .flex_1()
    .min_h(0)
    .w_full()
    .px(8)
    .pb(8)
    .gap(1)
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
        .child(svg(`${K.MOD}/icons/message-square.svg`).size(16).text_color(t.muted)),
    )
    .child(div().text_size(13).font_medium().text_color(t.foreground).child(filtered ? "Nothing matches this filter" : "Nothing has crossed this Mac yet"))
    .child(
      div()
        .max_w(264)
        .text_center()
        .whitespace_normal()
        .text_size(12)
        .line_height("17px")
        .text_color(t.muted)
        .child(
          filtered
            ? "Press f to move to the next filter."
            : "TalkTo messages delivered to a local agent, and chats between live agents through hc send, appear here.",
        ),
    );
}

function headerButton(view, t, id, label, icon, K, onClick) {
  const hot = view.hot === id;
  return h_flex()
    .id(id)
    .h(24)
    .px(8)
    .gap(4)
    .flex_none()
    .items_center()
    .rounded(6)
    .bg(t.surface)
    .border_1()
    .border_color(t.border)
    .hover((s) => s.bg(t.hover))
    .cursor_pointer()
    .role("button")
    .accessibility_label(label)
    .on_hover((on, cx) => view.setHot(id, on, cx))
    .on_click((_e, cx) => {
      view.hot = null;
      onClick(cx);
    })
    .when(Boolean(icon), (el) => el.child(svg(`${K.MOD}/icons/${icon}.svg`).size(12).flex_none().text_color(hot ? t.foreground : t.muted)))
    .child(div().text_size(11.5).font_medium().text_color(hot ? t.foreground : t.muted).child(label));
}

function backButton(view, t, K, id, onClick) {
  return h_flex()
    .id(id)
    .size(24)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(6)
    .hover((s) => s.bg(t.hover))
    .cursor_pointer()
    .role("button")
    .accessibility_label("Back")
    .on_click((_e, cx) => onClick(cx))
    .child(svg(`${K.MOD}/icons/chevron-left.svg`).size(14).text_color(t.muted));
}

function boundaryPill(t, font, K, boundary) {
  return h_flex()
    .h(20)
    .px(7)
    .flex_none()
    .items_center()
    .rounded(5)
    .bg(t.surface)
    .border_1()
    .border_color(t.border)
    .child(K.withMono(font, div().text_size(10.5).text_color(t.dim).child(boundaryLabel(boundary))));
}

/** Back, who is talking, and which way the last message crossed. */
export function remoteHeader(view, t, font, K, row, thread, jump) {
  const channel = row.kind === "channel";
  const sub = channel
    ? [thread?.serverName, row.memberCount ? `${row.memberCount} seen` : null].filter(Boolean).join(" · ")
    : [row.agentType, thread?.serverName].filter(Boolean).join(" · ");
  return h_flex()
    .flex_none()
    .w_full()
    .h(36)
    .pl(6)
    .pr(12)
    .gap(6)
    .items_center()
    .bg(t.background)
    .border_b_1()
    .border_color(t.border)
    .child(backButton(view, t, K, "chats-remote-back", (cx) => view.closeThread(cx)))
    .child(rowBadge(t, font, K, row, 16, 4))
    .child(div().flex_none().max_w(150).truncate().text_size(12).font_medium().text_color(t.foreground).child(row.title))
    .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(sub))
    .child(boundaryPill(t, font, K, row.boundary))
    .when(Boolean(jump?.live), (el) =>
      el.child(headerButton(view, t, "chats-remote-jump", jump.address, null, K, (cx) => view.jumpTo(jump.address, cx))),
    );
}

/** The same bar for a local pair opened from the My Computer list, above the usual pair header. */
export function localBackBar(view, t, font, K, row) {
  return h_flex()
    .flex_none()
    .w_full()
    .h(28)
    .pl(6)
    .pr(12)
    .gap(6)
    .items_center()
    .bg(t.chrome)
    .border_b_1()
    .border_color(t.border)
    .child(backButton(view, t, K, "chats-local-back", (cx) => view.closeThread(cx)))
    .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child("My Computer"))
    .child(K.withMono(font, div().flex_none().text_size(10.5).text_color(t.dim).child(boundaryLabel(row.boundary))));
}

function messageBody(t, m, selfNames) {
  const blocks = mentionBlocks(m.text, selfNames);
  const mine = t.accent;
  const other = t.ansi6 ?? t.accent;
  return v_flex()
    .w_full()
    .children(
      blocks.map((b) => {
        if (!b.parts) {
          return div().w_full().whitespace_normal().text_size(12.5).line_height("18px").text_color(t.foreground).child(b.text);
        }
        // Words wrap as flex items; punctuation glued to a mention stays attached to it.
        const words = [];
        for (const part of b.parts) {
          const el = div()
            .flex_none()
            .text_size(12.5)
            .line_height("18px")
            .when(part.mention, (x) => x.font_medium())
            .text_color(part.mention ? (part.self ? mine : other) : t.foreground)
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
}

/**
 * A remote conversation as a flat transcript: sender, time, text, then the receipts under it.
 * Bubbles stay the mark of local hc chat, so the two sides of the boundary never look alike.
 */
export function remoteStream(view, t, font, K, thread, messages, live) {
  const { visible, hiddenCount } = windowMessages(messages, view.msgWindow);
  const bounds = dayBounds(Date.now());
  const selfNames = [thread?.selfName].filter(Boolean);
  const selectedId = view.selMsgId || visible[visible.length - 1]?.id || null;
  const items = [];
  const msgIndex = new Map();
  let lastDay = "";

  if (hiddenCount > 0) {
    items.push(
      h_flex()
        .w_full()
        .py(4)
        .justify_center()
        .child(
          h_flex()
            .id("chats-remote-earlier")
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
              view.msgWindow += DEFAULT_MSG_WINDOW;
              cx.notify();
            })
            .child(`Show ${Math.min(hiddenCount, DEFAULT_MSG_WINDOW)} earlier (${hiddenCount} hidden)`),
        ),
    );
  }

  visible.forEach((m, i) => {
    const day = formatDayFast(m.ts, bounds);
    if (day && day !== lastDay) {
      lastDay = day;
      items.push(
        h_flex()
          .w_full()
          .my(6)
          .gap(10)
          .items_center()
          .child(div().h(1).flex_1().bg(t.border))
          .child(div().flex_none().text_size(11).font_medium().text_color(t.dim).child(day))
          .child(div().h(1).flex_1().bg(t.border)),
      );
    }
    const prev = i > 0 ? visible[i - 1] : null;
    const grouped = Boolean(prev) && formatDayFast(prev.ts, bounds) === day && prev.outbound === m.outbound
      && (prev.from || prev.fromName) === (m.from || m.fromName) && Math.abs((m.ts || 0) - (prev.ts || 0)) < 180_000
      && !prev.wakes.length;
    const selected = m.id === selectedId;
    const name = m.fromName || (m.outbound ? thread?.selfName : null) || m.from || "unknown";
    const nameColor = m.outbound ? t.accent : t.foreground;
    const via = m.via
      ? [`via ${m.via.address}`, m.via.name, m.sequence !== null && m.sequence !== undefined ? `seq ${m.sequence}` : null].filter(Boolean).join(" · ")
      : null;

    msgIndex.set(m.id, items.length);
    items.push(
      v_flex()
        .id(`chats-rmsg-${i}`)
        .w_full()
        .flex_none()
        .when(!grouped, (el) => el.mt(8))
        .pl(8)
        .pr(6)
        .py(3)
        .gap(2)
        .border_l_2()
        .border_color(selected ? t.accent : CLEAR)
        .when(selected, (el) => el.bg(K.alpha(t.foreground, "08")))
        .cursor_pointer()
        .on_click((_e, cx) => view.selectMessage(m.id, cx))
        .when(!grouped, (el) =>
          el.child(
            h_flex()
              .w_full()
              .gap(6)
              .items_center()
              .child(div().flex_none().max_w(180).truncate().text_size(12).font_medium().text_color(nameColor).child(name))
              .when(Boolean(m.fromAgentType), (x) => x.child(div().flex_none().text_size(10.5).text_color(t.dim).child(m.fromAgentType)))
              .when(m.isUrgent, (x) => x.child(div().flex_none().text_size(10.5).font_medium().text_color(t.blocked ?? t.accent).child("urgent")))
              .child(div().flex_1())
              .child(K.withMono(font, div().flex_none().text_size(10.5).text_color(t.dim).child(formatClock(m.ts)))),
          ),
        )
        .child(messageBody(t, m, selfNames))
        .when(Boolean(m.partial), (el) =>
          el.child(div().text_size(10.5).text_color(t.dim).child("First line only · held, did not wake a terminal")),
        )
        .when(Boolean(via), (el) => el.child(K.withMono(font, div().text_size(10.5).text_color(t.dim).child(via))))
        .children(
          m.wakes.map((w, j) => {
            const alive = Boolean(w.address && live.has(w.address));
            return h_flex()
              .id(`chats-wake-${i}-${j}`)
              .flex_none()
              .gap(6)
              .items_center()
              .when(alive, (el) =>
                el
                  .cursor_pointer()
                  .role("button")
                  .accessibility_label(`Focus ${w.address}`)
                  .on_click((_e, cx) => view.jumpTo(w.address, cx)),
              )
              .child(wakeMark(t, font, K, w.label))
              .child(K.withMono(font, div().flex_none().text_size(10.5).text_color(t.dim).child(formatClock(w.at))))
              .when(!alive, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("exited")));
          }),
        )
        .when(m.confirms.length > 0, (el) =>
          el.child(
            K.withMono(
              font,
              div().text_size(10.5).text_color(t.dim).child(`confirmed by ${m.confirms.map((c) => c.name || c.by).join(", ")}`),
            ),
          ),
        ),
    );
  });
  view.msgRowIndex = msgIndex;
  view.visibleMsgIds = visible.map((m) => m.id);

  return v_flex()
    .id("chats-remote-stream")
    .flex_1()
    .min_h(0)
    .w_full()
    .px(8)
    .py(8)
    .overflow_y_scrollbar()
    .track_scroll(view.scroll)
    .children(items);
}

/** Raw provenance of one message. Replaces the stream until closed. */
export function inspector(view, t, font, K, message, thread, live) {
  const rows = provenanceRows(message, thread, view.index);
  const file = rawEventFile(view.storeDir, message);
  const field = (id, label, value, onClick = null) =>
    v_flex()
      .id(`chats-prov-${id}`)
      .w_full()
      .flex_none()
      .px(12)
      .py(6)
      .gap(2)
      .border_b_1()
      .border_color(K.alpha(t.border, "80"))
      .when(Boolean(onClick), (el) => el.cursor_pointer().role("button").hover((s) => s.bg(t.hover)).on_click(onClick))
      .child(div().text_size(10.5).text_color(t.dim).child(label))
      .child(
        K.withMono(
          font,
          div().w_full().whitespace_normal().text_size(11.5).line_height("16px").text_color(onClick ? t.accent : t.foreground).child(String(value)),
        ),
      );

  return v_flex()
    .flex_1()
    .min_h(0)
    .w_full()
    .child(
      h_flex()
        .flex_none()
        .w_full()
        .h(36)
        .pl(6)
        .pr(12)
        .gap(6)
        .items_center()
        .border_b_1()
        .border_color(t.border)
        .child(backButton(view, t, K, "chats-prov-back", (cx) => view.closeInspector(cx)))
        .child(div().flex_none().text_size(12).font_medium().text_color(t.foreground).child("Event"))
        .child(K.withMono(font, div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(message.id || ""))),
    )
    .child(
      v_flex()
        .id("chats-prov-scroll")
        .flex_1()
        .min_h(0)
        .w_full()
        .overflow_y_scrollbar()
        .children(
          rows.map((r, i) => {
            const alive = Boolean(r.terminal && live.has(r.terminal));
            return field(i, r.label, r.value, alive ? (_e, cx) => view.jumpTo(r.terminal, cx) : null);
          }),
        )
        .when(Boolean(file), (el) => el.child(field("file", "raw event file", file, () => view.openInFiles(file))))
        .when(Boolean(message.text), (el) =>
          el.child(
            v_flex()
              .w_full()
              .flex_none()
              .px(12)
              .py(8)
              .gap(4)
              .child(div().text_size(10.5).text_color(t.dim).child("text"))
              .child(div().w_full().whitespace_normal().text_size(12).line_height("17px").text_color(t.muted).child(message.text)),
          ),
        ),
    );
}

/** Footer hints: `[key, label]` pairs, plus an optional plain note on the left. */
export function footer(t, font, K, hints, note = null) {
  return h_flex()
    .flex_none()
    .w_full()
    .h(30)
    .px(12)
    .gap(10)
    .items_center()
    .overflow_x_hidden()
    .bg(t.chrome)
    .border_t_1()
    .border_color(t.border)
    .when(Boolean(note), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(note)))
    .children(
      hints.map(([key, label]) =>
        h_flex()
          .flex_none()
          .gap(4)
          .items_center()
          .child(K.keycap(key, t, font))
          .child(div().text_size(11).text_color(t.dim).child(label)),
      ),
    );
}
