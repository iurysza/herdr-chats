// Keyboard focus stops and visible 2px accent focus rings for Herdr Chats.
// Every interactive control gets a real GPUI focus handle (tab_index 0), Enter/Space activation,
// and a 2px inset accent ring while navigating with the keyboard (focus-visible).
import { div } from "gpui-kit";
import { RADIUS } from "./ui/tokens.js";

const POOL = 160;
const LOW_WATER = 32;

/**
 * Allocate the focus-handle pool in init() (GPUI forbids creating focus handles during render).
 * @param {any} view
 * @param {any} cx
 * @param {{ keyboard?: boolean }} [opts]
 */
export function stopsInit(view, cx, { keyboard = false } = {}) {
  const free = Array.from({ length: POOL }, () => cx.focus_handle());
  view.kbFocus = Boolean(keyboard);
  view.fs = { handles: new Map(), free, own: new Set(free), used: new Set(), misses: 0 };
}

/** Mark the start of a render pass so unused handles from unmounted views can be reclaimed. */
export function beginStops(view) {
  const s = view?.fs;

  if (!s) return;
  s.used.clear();
  s.misses = 0;
}

/** Return handles for unmounted stops back to the free pool so long sessions never exhaust handles. */
export function reclaimStops(view) {
  const s = view?.fs;

  if (!s) return;

  for (const [id, h] of s.handles) {
    if (s.used.has(id) || h?.is_focused?.()) continue;
    s.handles.delete(id);

    if (s.own.has(h)) s.free.push(h);
  }
}

/** Release all pooled focus handles in close(). */
export function stopsEnd(view) {
  const s = view?.fs;

  if (!s) return;

  for (const h of s.own) {
    try { h?.release?.(); } catch { /* ignore */ }
  }

  s.handles.clear();
  s.free.length = 0;
  s.own.clear();
}

/** Top up the handle pool outside render() (e.g. from key handlers) when long lists grow. */
export function topUpStops(view, cx) {
  const s = view?.fs;

  if (!s || typeof cx?.focus_handle !== "function") return;
  const need = Math.max(LOW_WATER, s.misses + LOW_WATER);

  while (s.free.length < need) {
    const h = cx.focus_handle();
    s.own.add(h);
    s.free.push(h);
  }

  s.misses = 0;
}

/** Get or claim a stable focus handle for `id`. Returns null if the pool is exhausted. */
export function handleOf(view, id) {
  const s = view?.fs;

  if (!s || !id) return null;
  s.used.add(id);
  let h = s.handles.get(id);

  if (!h && s.free.length) {
    h = s.free.pop();
    s.handles.set(id, h);
  }

  if (!h) s.misses++;

  return h ?? null;
}

/** The id of the stop that currently holds keyboard focus, or null. */
export function onStop(view) {
  const s = view?.fs;

  if (!s) return null;

  for (const [id, h] of s.handles) {
    if (h?.is_focused?.()) return id;
  }

  return null;
}

/** Move keyboard focus to a named stop and turn on visible focus rings. */
export function focusStop(view, id, cx) {
  const h = handleOf(view, id);

  if (!h) return false;
  view.kbFocus = true;
  h.focus();
  cx?.notify?.();

  return true;
}

/** Draw the layout's 2px inset accent focus ring over `el` without shifting layout. */
export function withFocusRing(el, t, radius = RADIUS.md) {
  return el.relative().child(
    div()
      .absolute()
      .inset_0()
      .rounded(radius)
      .border(2)
      .border_color(t.accent),
  );
}

/**
 * Make `el` a native GPUI tab stop with a visible 2px accent ring and Enter/Space activation.
 * Call last on the control so the inset ring paints over its children.
 * @param {any} view
 * @param {any} t theme
 * @param {string} id unique stop id
 * @param {any} el GPUI element
 * @param {number} [radius] RADIUS token from ui/tokens.js
 * @param {{ act?: (cx: any) => void, keyDown?: (e: any, cx: any) => boolean | void, role?: string, label?: string, selected?: boolean }} [opts]
 */
export function stop(view, t, id, el, radius = RADIUS.md, { act, keyDown, role, label, selected } = {}) {
  let out = el;

  if (role) out = out.role(role);

  if (label) out = out.accessibility_label(label);

  if (typeof selected === "boolean") out = out.aria_selected(selected);
  const h = handleOf(view, id);

  if (!h) return out;
  const focused = Boolean(view.kbFocus && h.is_focused?.());

  return out
    .track_focus(h)
    .tab_index(0)
    .when(Boolean(act) || Boolean(keyDown), (e) =>
      e.on_key_down((ev, cx) => {
        // Ignore keys bubbling up from a nested focusable control.
        if (!h.is_focused?.()) return;

        if (keyDown && keyDown(ev, cx)) {
          cx.stop_propagation();

          return;
        }

        const k = String(ev.key || "").toLowerCase();

        if (act && (k === "enter" || k === "space") && !ev.modifiers?.platform && !ev.modifiers?.control && !ev.modifiers?.alt) {
          view.kbFocus = true;
          cx.stop_propagation();
          act(cx);
        }
      }),
    )
    .when(focused, (e) => withFocusRing(e, t, radius));
}
