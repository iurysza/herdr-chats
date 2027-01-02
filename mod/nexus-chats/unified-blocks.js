// Message presentation primitives: structured header strip, day dividers, fills, metadata,
// and multi-paragraph markdown-like block rendering with @mention highlighting.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  clipLongMessage,
  formatClock,
  mentionBlocks,
  parseMessageBlocks,
} from "./model.js";
import { RADIUS, TEXT } from "./ui/tokens.js";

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
                    .min_w(22)
                    .text_right()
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
    .when(clipped.truncated && Boolean(expandKey), (el) => {
      const expandEl = h_flex()
        .id(toggleId)
        .min_w(160)
        .cursor_pointer()
        .role("button")
        .accessibility_label(expanded ? "Show less of this message" : "Show the whole message")
        .text_size(TEXT.body)
        .text_color(t.accent)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); view.toggleExpandMessage(expandKey, cx); })
        .child(expanded ? "Show less" : "Show more");

      return el.child(
        K.stop(view, t, toggleId, expandEl, RADIUS.sm, {
          act: (cx) => {
            view.toggleExpandMessage(expandKey, cx);
            view.focusStop?.(toggleId, cx);
          },
        }),
      );
    });
}
