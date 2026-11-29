import { shared, setShared, layout } from "herdr";

const KEY = "t3.panelFocus";
const PANEL_FOCUS_FRESH = 1500;

const findNode = (node, id) =>
  node?.id === id ? node : (node?.children ?? []).reduce((hit, c) => hit ?? findNode(c, id), null);

export function slotInFront(slot) {
  const root = layout();
  const panel = findNode(root, "panel");
  return Boolean(panel && !panel.hidden && findNode(root, "panel-body")?.active === slot);
}

export function askPanelFocus(slot) {
  const now = Date.now();
  setShared(KEY, { slot, n: Math.max(now, Number(shared(KEY)?.n ?? 0) + 1), at: now });
}

/**
 * Reactive panel focus handoff with zero permanent polling timer.
 * Schedules `handle().focus()` via a one-shot timer (GPUI forbids calling
 * `FocusHandle.focus()` synchronously inside `render()`).
 */
export function claimPanelFocus(view, slot, cx, handle) {
  const want = shared(KEY);
  if (!want || want.slot !== slot || view.panelFocused === want.n || view.panelFocusPending === want.n || Date.now() - want.at > PANEL_FOCUS_FRESH) return;
  view.panelFocusPending = want.n;
  const attempt = (delayMs, retriesLeft) => {
    cx.timer?.after?.(delayMs, (cx) => {
      const again = shared(KEY);
      if (!again || again.slot !== slot || view.panelFocused === again.n || Date.now() - again.at > PANEL_FOCUS_FRESH) return;
      if (slotInFront(slot)) {
        const h = handle();
        h.focus();
        if (h.is_focused()) {
          view.panelFocused = again.n;
          cx.notify();
          return;
        }
      }
      if (retriesLeft > 0) attempt(50, retriesLeft - 1);
    });
  };
  attempt(0, 3);
}
