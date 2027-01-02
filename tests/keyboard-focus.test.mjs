// Regression tests for Chats keyboard navigation, tab stops, visible focus rings, and focus restoration.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { parseIndex } from "../mod/chats/model.js";

let currentFocus = null;
const host = (globalThis.__kbHost = {
  checking: true,
  shared: {},
  props: {},
  focused: { terminal: "t1", pane: "p1" },
  terminals: [],
  agents: [],
  spaces: [{ id: "sp1", active: true }],
  runs: [],
  closedOverlay: null,
});

function makeEl(tag, text) {
  const el = {
    tag,
    props: { text },
    items: [],
    handlers: {},
  };
  const proxy = new Proxy(el, {
    get(target, prop) {
      if (prop === "when") {
        return (cond, fn) => (cond ? fn(proxy) : proxy);
      }
      if (prop === "child") {
        return (c) => {
          if (c !== null && c !== undefined && c !== false) target.items.push(c);
          return proxy;
        };
      }
      if (prop === "children") {
        return (arr) => {
          for (const c of arr || []) if (c !== null && c !== undefined && c !== false) target.items.push(c);
          return proxy;
        };
      }
      if (prop in target) return target[prop];
      if (String(prop).startsWith("on_")) {
        return (...args) => {
          const key = args.length === 2 ? `${String(prop)}:${args[0]}` : String(prop);
          const fn = args[args.length - 1];
          const prev = target.handlers[key];
          target.handlers[key] = prev
            ? (...a) => {
                prev(...a);
                fn(...a);
              }
            : fn;
          return proxy;
        };
      }
      return (...args) => {
        target.props[String(prop)] = args.length === 0 ? true : args.length === 1 ? args[0] : args;
        return proxy;
      };
    },
  });
  return proxy;
}

const fake = {
  "gpui-kit": `
    export class View {}
    export const div = () => globalThis.__makeEl("div");
    export const svg = (p) => globalThis.__makeEl("svg", p);
    export const image = (p) => globalThis.__makeEl("image", p);
  `,
  "gpui-base": `
    export const v_flex = () => globalThis.__makeEl("v_flex");
    export const h_flex = () => globalThis.__makeEl("h_flex");
    export const Popup = { new: (id, trigger) => globalThis.__makeEl("Popup", id).child(trigger) };
    export const ScrollHandle = { new: () => ({ scrolled: [], scroll_to_item(i) { this.scrolled.push(i); }, release() {} }) };
  `,
  herdr: `
    export const focused = () => globalThis.__kbHost.focused;
    export const terminals = () => globalThis.__kbHost.terminals;
    export const agents = () => globalThis.__kbHost.agents;
    export const spaces = () => globalThis.__kbHost.spaces;
    export const shared = (k) => globalThis.__kbHost.shared[k];
    export const setShared = (k, v) => { globalThis.__kbHost.shared[k] = v; };
    export const props = () => globalThis.__kbHost.props;
    export const run = (cmd, args) => { globalThis.__kbHost.runs.push([cmd, args]); };
    export const closeOverlay = (k) => { globalThis.__kbHost.closedOverlay = k; };
    export const checking = () => globalThis.__kbHost.checking;
    export const home = () => "/h";
    export const appHome = () => "/a";
    export const settings = () => ({ font_family: "JetBrains Mono" });
    export const theme = () => ({
      background: "#111111", surface: "#1a1a1a", chrome: "#161616", raised: "#222222",
      hover: "#262626", selected: "#2a2a38", border: "#333333", input: "#444444",
      foreground: "#eeeeee", muted: "#aaaaaa", dim: "#777777", accent: "#6699ff",
      solid: "#6699ff", solid_foreground: "#ffffff", ansi1: "#ff5555", ansi2: "#55cc77", ansi6: "#55bbdd",
      working: "#ffaa33", blocked: "#ff5555",
    });
    export const window = () => ({ visible: true, platform: "macos" });
    export const keys = () => [];
    export const layout = () => null;
    export const exec = async () => ({ code: 0, stdout: "" });
    export const hc = async () => ({ code: 0, stdout: "{}" });
    export const readTextFile = async () => "";
    export const writeTextFile = async () => {};
    export const watchFolder = () => ({ cancel() {} });
    export const nextCommand = () => new Promise(() => {});
  `,
};

globalThis.__makeEl = makeEl;
registerHooks({
  resolve: (s, c, next) => (fake[s] ? { url: `kb:${s}`, shortCircuit: true } : next(s, c)),
  load: (u, c, next) => (u.startsWith("kb:") ? { format: "module", source: fake[u.slice(3)], shortCircuit: true } : next(u, c)),
});

const { default: Chats } = await import("../mod/chats/main.js");
const { beginStops, focusStop, onStop, reclaimStops, stop, stopsEnd, stopsInit, topUpStops } = await import("../mod/chats/focus.js");

function makeCx() {
  let notified = 0;
  let stopped = 0;
  return {
    get notified() { return notified; },
    get stopped() { return stopped; },
    notify() { notified++; },
    stop_propagation() { stopped++; },
    spawn() {},
    timer: { after() { return { cancel() {} }; }, every() { return { cancel() {} }; } },
    focus_handle() {
      const h = {
        released: false,
        focus() { currentFocus = h; },
        is_focused: () => currentFocus === h,
        release() { h.released = true; if (currentFocus === h) currentFocus = null; },
      };
      return h;
    },
  };
}

function walk(node, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push(node);
  for (const c of node.items || []) walk(c, out);
  return out;
}

const findById = (root, id) => walk(root).find((n) => n.props?.id === id) || null;
const hasAccentRing = (node) =>
  (node?.items || []).some((c) => c?.props?.absolute && c?.props?.border === 2 && c?.props?.border_color === "#6699ff");

function buildView(opts = {}) {
  currentFocus = null;
  host.shared = {};
  host.props = opts.overlay ? { overlay: "chats" } : {};
  host.runs = [];
  host.closedOverlay = null;
  host.focused = { terminal: "t1", pane: "p1" };
  host.agents = [
    { address: "t1", space: "sp1", status: "idle", app: "pi", program: { key: "pi", agent: true } },
    { address: "t2", space: "sp1", status: "working", app: "pi", program: { key: "pi", agent: true } },
  ];
  host.terminals = [
    { address: "t1", name: "Lead", status: "idle", labels: { project: "demo", "project.role": "lead" }, program: { key: "pi", agent: true } },
    { address: "t2", name: "Worker", parent: "t1", status: "working", labels: { project: "demo", "project.role": "worker" }, program: { key: "pi", agent: true } },
  ];

  const now = Date.now();
  const idx = parseIndex(JSON.stringify({
    version: 1,
    updatedAt: now,
    agents: {
      t1: { id: "t1", address: "t1", name: "Lead", program: "pi" },
      t2: { id: "t2", address: "t2", name: "Worker", program: "pi" },
      t9: { id: "t9", address: "t9", name: "ClosedWorker", program: "pi" },
    },
    threads: {
      "t1--t2": { id: "t1--t2", a: "t1", b: "t2", aAddress: "t1", bAddress: "t2", count: 85, lastAt: now - 10_000, lastFrom: "t2", lastPreview: "Ready" },
      "t1--t9": { id: "t1--t9", a: "t1", b: "t9", aAddress: "t1", bAddress: "t9", count: 1, lastAt: now - 50_000, lastFrom: "t9", lastPreview: "Old" },
      "tt-deadbeef-ch-c1": {
        id: "tt-deadbeef-ch-c1", type: "channel", transport: "talkto", serverId: "deadbeef-0000-4000-8000-000000000001",
        serverName: "pod", conversationId: "c1", conversationName: "#ops",
        members: [{ id: "p1", name: "Quill", agentType: "hermes" }],
        count: 1, lastAt: now - 5_000, boundary: "ext->local", lastFromName: "Quill", lastPreview: "Deploy",
        selfId: "p2", selfName: "Bot",
        lastWake: { at: now - 4_000, of: "tt:deadbeef:m1", by: "t1", byName: "Lead", address: "t1" },
      },
    },
  }));

  const cx = makeCx();
  const v = new Chats();
  host.checking = true;
  v.init(host.props, cx);
  host.checking = false;
  v.index = idx;
  v.indexGen = 1;
  v.lastRawIdx = "seeded";
  v.lastAgent = "t1";
  v.kbFocus = true;
  v.listFocus.focus();
  return { v, cx, now };
}

test("focus.js: tab_index(0), Enter/Space activation, 2px accent ring, reclaim & pool top-up", () => {
  const cx = makeCx();
  const v = {};
  stopsInit(v, cx, { keyboard: true });
  const t = { accent: "#6699ff" };

  let acted = 0;
  beginStops(v);
  const el = stop(v, t, "btn-1", makeEl("div").id("btn-1"), 8, { role: "button", label: "Save", act: () => acted++ });
  assert.equal(el.props.tab_index, 0);
  assert.equal(el.props.role, "button");
  assert.equal(el.props.accessibility_label, "Save");
  assert.equal(hasAccentRing(el), false);

  focusStop(v, "btn-1", cx);
  assert.equal(onStop(v), "btn-1");
  const lit = stop(v, t, "btn-1", makeEl("div").id("btn-1"), 8, { act: () => acted++ });
  assert.equal(hasAccentRing(lit), true);
  lit.handlers.on_key_down({ key: "enter", modifiers: {} }, cx);
  lit.handlers.on_key_down({ key: "space", modifiers: {} }, cx);
  assert.equal(acted, 2);

  // Modifier chords do not trigger stop act; unfocused stop ignores bubbled Enter.
  lit.handlers.on_key_down({ key: "enter", modifiers: { platform: true } }, cx);
  assert.equal(acted, 2);
  currentFocus = null;
  lit.handlers.on_key_down({ key: "enter", modifiers: {} }, cx);
  assert.equal(acted, 2);

  // Reclaim returns unmounted stops to free pool; topUpStops grows pool after misses.
  beginStops(v);
  reclaimStops(v);
  assert.equal(v.fs.handles.size, 0);
  for (let i = 0; i < 170; i++) stop(v, t, `row-${i}`, makeEl("div"), 8);
  assert.ok(v.fs.misses > 0);
  topUpStops(v, cx);
  assert.equal(v.fs.misses, 0);
  assert.ok(v.fs.free.length >= 32);

  stopsEnd(v);
  assert.equal(v.fs.handles.size, 0);
});

test("Tab no longer switches scope; s and m still toggle scope", () => {
  const { v, cx } = buildView();
  const ui = { scope: "terminal", mode: "peers", showList: true, canBackToPeerList: false, jump: null, cursorJump: null };
  v.onKey({ key: "tab", modifiers: {} }, cx, null, ui);
  assert.equal(v.scope, null, "Tab must not toggle scope");
  assert.equal(cx.stopped, 0, "Tab must pass through to native GPUI focus traversal");

  v.onKey({ key: "s", modifiers: {} }, cx, null, ui);
  assert.equal(v.scope, "computer");
  assert.equal(cx.stopped, 1);
});

test("Overlay close button, scope tabs, filter chips, section toggles, and list rows are Tab-focusable with rings", () => {
  const { v, cx } = buildView({ overlay: true });
  v.showAll = true;
  let tree = v.render(cx);

  // Overlay close button
  const closeBtn = findById(tree, "chats-overlay-close");
  assert.equal(closeBtn.props.tab_index, 0);
  assert.equal(closeBtn.props.role, "button");
  focusStop(v, "chats-overlay-close", cx);
  tree = v.render(cx);
  assert.equal(hasAccentRing(findById(tree, "chats-overlay-close")), true);
  findById(tree, "chats-overlay-close").handlers.on_key_down({ key: "enter", modifiers: {} }, cx);
  assert.equal(host.closedOverlay, "chats");

  // Scope bar tabs + Left/Right keyboard switch
  const termTab = findById(tree, "chats-scope-terminal");
  const compTab = findById(tree, "chats-scope-computer");
  assert.equal(termTab.props.tab_index, 0);
  assert.equal(compTab.props.tab_index, 0);
  assert.equal(termTab.props.role, "tab");
  focusStop(v, "chats-scope-terminal", cx);
  tree = v.render(cx);
  assert.equal(hasAccentRing(findById(tree, "chats-scope-terminal")), true);
  findById(tree, "chats-scope-terminal").handlers.on_key_down({ key: "right", modifiers: {} }, cx);
  assert.equal(v.scope, "computer");
  assert.equal(onStop(v), "chats-scope-computer");

  // Filter chips in My Computer
  tree = v.render(cx);
  for (const id of ["chats-filter-all", "chats-filter-external", "chats-filter-local", "chats-filter-woke"]) {
    const chipEl = findById(tree, id);
    assert.equal(chipEl.props.tab_index, 0, id);
    assert.equal(chipEl.props.role, "button", id);
    assert.ok(chipEl.props.accessibility_label, id);
  }
  focusStop(v, "chats-filter-external", cx);
  tree = v.render(cx);
  assert.equal(hasAccentRing(findById(tree, "chats-filter-external")), true);
  findById(tree, "chats-filter-external").handlers.on_key_down({ key: "enter", modifiers: {} }, cx);
  assert.equal(v.filter, "external");
  assert.equal(onStop(v), "chats-filter-external");

  // Collapsible LOCAL PAIRS section toggle + focus retention on fold
  v.filter = "all";
  v.localOpen = true;
  tree = v.render(cx);
  const localSec = findById(tree, "chats-section-local");
  assert.equal(localSec.props.tab_index, 0);
  assert.match(localSec.props.accessibility_label, /expanded/i);
  focusStop(v, "chats-urow-t1--t2", cx);
  v.toggleLocal(cx);
  assert.equal(v.localOpen, false);
  assert.equal(onStop(v), "chats-section-local", "folding section moves focus to its toggle header");
});

test("Thread header, Show earlier, messages, expand chips, attachments, wake receipts, and inspector are keyboard-accessible", () => {
  const { v, cx, now } = buildView();
  const longText = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}: details`).join("\n");
  const msgs = Array.from({ length: 82 }, (_, i) => ({
    id: `m-${i}`,
    ts: now - (85 - i) * 60_000,
    observedAt: now - (85 - i) * 60_000,
    from: "t2",
    to: "t1",
    fromAddress: "t2",
    toAddress: "t1",
    kind: "message",
    text: i === 81 ? longText : `Msg ${i}`,
    attachments: i === 81
      ? [
          { path: "/tmp/a.png", name: "a.png", size: 100, isImage: true },
          { path: "/tmp/b.js", name: "b.js", size: 50, isImage: false },
        ]
      : [],
  }));
  v.selectedThreadId = "t1--t2";
  v.loadedThreadId = "t1--t2";
  v.showAll = false;
  v.messages = msgs;

  let tree = v.render(cx);
  // Header buttons
  for (const id of ["chats-thread-back", "chats-hdr-peek", "chats-hdr-inspect", "chats-hdr-jump", "chats-load-earlier"]) {
    const el = findById(tree, id);
    assert.ok(el, `${id} should render`);
    assert.equal(el.props.tab_index, 0, id);
    assert.equal(el.props.role, "button", id);
    assert.ok(el.props.accessibility_label, id);
  }

  // Last message card + expand chip + image & file attachments
  const lastMsg = findById(tree, "chats-lmsg-79");
  assert.equal(lastMsg.props.tab_index, 0);
  assert.equal(lastMsg.props.role, "button");
  assert.match(lastMsg.props.accessibility_label, /Message from/);
  const imgAtt = findById(tree, "chat-att-79-0");
  const fileAtt = findById(tree, "chat-att-79-1");
  assert.equal(imgAtt.props.tab_index, 0);
  assert.equal(fileAtt.props.tab_index, 0);
  const expandChip = walk(tree).find((n) => String(n.props?.id || "").startsWith("chats-expand-"));
  assert.ok(expandChip, "Show full message chip should render");
  assert.equal(expandChip.props.tab_index, 0);

  // Opening Provenance Inspector moves focus to Close; clickable rows are labeled tab stops; closing restores focus to Inspector button
  v.toggleInspector(cx);
  assert.equal(v.inspecting, true);
  assert.equal(onStop(v), "chats-prov-close");
  tree = v.render(cx);
  assert.equal(hasAccentRing(findById(tree, "chats-prov-close")), true);
  const provFile = findById(tree, "chats-prov-file");
  assert.equal(provFile.props.tab_index, 0);
  assert.equal(provFile.props.role, "button");
  assert.match(provFile.props.accessibility_label, /Open raw event file/);
  v.closeInspector(cx);
  assert.equal(v.inspecting, false);
  assert.equal(onStop(v), "chats-hdr-inspect");

  // Back to peer list restores focus to the originating peer row
  v.backToPeerList(cx);
  assert.equal(v.showAll, true);
  assert.equal(onStop(v), "chats-row-t1--t2");

  // Remote thread wake receipt chip is a Tab stop when terminal is live
  v.scope = "computer";
  v.openId = "tt-deadbeef-ch-c1";
  v.selectedThreadId = "tt-deadbeef-ch-c1";
  v.loadedThreadId = "tt-deadbeef-ch-c1";
  v.messages = [{
    id: "tt:deadbeef:m1",
    ts: now - 5_000,
    observedAt: now - 5_000,
    from: "p1",
    fromName: "Quill",
    text: "Deploy",
    outbound: false,
    wakes: [{ address: "t1", label: "woke t1 · Lead", at: now - 4_000 }],
    confirms: [],
  }];
  tree = v.render(cx);
  const wakeChip = findById(tree, "chats-wake-0-0");
  assert.ok(wakeChip, "live wake receipt chip should render");
  assert.equal(wakeChip.props.tab_index, 0);
  assert.equal(wakeChip.props.role, "button");
  focusStop(v, "chats-wake-0-0", cx);
  tree = v.render(cx);
  assert.equal(hasAccentRing(findById(tree, "chats-wake-0-0")), true);
  findById(tree, "chats-wake-0-0").handlers.on_key_down({ key: "enter", modifiers: {} }, cx);
  assert.deepEqual(host.runs[host.runs.length - 1], ["agent.focus", { terminal: "t1" }]);

  // Closing remote thread restores focus to its My Computer list row
  v.closeThread(cx);
  assert.equal(onStop(v), "chats-urow-tt-deadbeef-ch-c1");
});

test("Scope tabs ignore Cmd/Ctrl/Alt+Left/Right chords so app shortcuts are not swallowed", () => {
  const { v, cx } = buildView();
  v.showAll = true;
  v.scope = "terminal";
  let tree = v.render(cx);
  focusStop(v, "chats-scope-terminal", cx);
  tree = v.render(cx);
  const termTab = findById(tree, "chats-scope-terminal");
  const stoppedBefore = cx.stopped;

  for (const modifiers of [{ platform: true }, { control: true }, { alt: true }]) {
    for (const key of ["left", "right"]) {
      termTab.handlers.on_key_down({ key, modifiers }, cx);
      assert.equal(v.scope, "terminal", `${JSON.stringify(modifiers)}+${key} must not switch scope`);
      assert.equal(cx.stopped, stoppedBefore, `${JSON.stringify(modifiers)}+${key} must not stop propagation`);
      assert.equal(onStop(v), "chats-scope-terminal");
    }
  }

  // Bare Right arrow still switches scope and stops propagation.
  termTab.handlers.on_key_down({ key: "right", modifiers: {} }, cx);
  assert.equal(v.scope, "computer");
  assert.equal(cx.stopped, stoppedBefore + 1);
  assert.equal(onStop(v), "chats-scope-computer");
});

test("Returning to peer list via 'a' or onCommand('all') restores focus to peer row", () => {
  const { v, cx, now } = buildView();
  const seedThread = () => {
    v.scope = "terminal";
    v.selectedThreadId = "t1--t2";
    v.loadedThreadId = "t1--t2";
    v.showAll = false;
    v.messages = [{ id: "m-1", ts: now - 1000, observedAt: now - 1000, from: "t2", to: "t1", fromAddress: "t2", toAddress: "t1", kind: "message", text: "Hi", attachments: [] }];
    v.render(cx);
    focusStop(v, "chats-hdr-inspect", cx);
    assert.equal(onStop(v), "chats-hdr-inspect");
  };

  // Via 'a' key in thread view
  seedThread();
  const ui = { scope: "terminal", mode: "peers", showList: false, canBackToPeerList: true, jump: "t2", cursorJump: null };
  v.onKey({ key: "a", modifiers: {} }, cx, null, ui);
  assert.equal(v.showAll, true);
  assert.equal(onStop(v), "chats-row-t1--t2", "'a' must restore focus to originating peer row");

  // Via onCommand('all')
  seedThread();
  v.onCommand("all", cx);
  assert.equal(v.showAll, true);
  assert.equal(onStop(v), "chats-row-t1--t2", "onCommand('all') must restore focus to originating peer row");
});

test("Folding a section only moves focus when the focused row belongs to that section", () => {
  const { v, cx } = buildView();

  // My Computer: focus on CHANNELS row must stay put when folding LOCAL PAIRS
  v.scope = "computer";
  v.filter = "all";
  v.localOpen = true;
  v.render(cx);
  focusStop(v, "chats-urow-tt-deadbeef-ch-c1", cx);
  v.toggleLocal(cx);
  assert.equal(v.localOpen, false);
  assert.equal(onStop(v), "chats-urow-tt-deadbeef-ch-c1", "folding LOCAL PAIRS must not steal focus from CHANNELS");

  // This agent: focus on active worker row must stay put when folding CLOSED
  v.scope = "terminal";
  v.showAll = true;
  v.foldedPeers.delete("closed");
  v.render(cx);
  focusStop(v, "chats-row-t1--t2", cx);
  v.togglePeerSection("closed", cx);
  assert.equal(v.foldedPeers.has("closed"), true);
  assert.equal(onStop(v), "chats-row-t1--t2", "folding CLOSED must not steal focus from active worker row");

  // This agent: focus on a CLOSED peer row moves to chats-section-closed when folding CLOSED
  v.foldedPeers.delete("closed");
  v.render(cx);
  focusStop(v, "chats-row-t1--t9", cx);
  v.togglePeerSection("closed", cx);
  assert.equal(v.foldedPeers.has("closed"), true);
  assert.equal(onStop(v), "chats-section-closed", "folding CLOSED moves focus from its row to its section toggle");
});

test("First render in panel mode (keyboard: false) does not flip kbFocus to true while panelFocused is unset", () => {
  const { v, cx } = buildView({ overlay: false });
  v.kbFocus = false;
  v.panelFocused = undefined;
  v.lastPanelFocused = null;

  v.render(cx);
  assert.equal(v.kbFocus, false, "first render with panelFocused == null must keep kbFocus false");

  v.panelFocused = 1;
  v.render(cx);
  assert.equal(v.kbFocus, true, "subsequent panel focus request flips kbFocus to true");
});
