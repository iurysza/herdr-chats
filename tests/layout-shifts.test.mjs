// Regression tests for layout-shift invariants in mod/nexus-chats/main.js and mod/nexus-chats/unified.js.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Minimal recording GPUI element builder so we can inspect rendered props/children in Node.
const gpuiKitSrc = `
export class View {}
function makeEl(kind, arg) {
  const node = { kind, arg, props: {}, _children: [] };
  const proxy = new Proxy(node, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "when") {
        return (cond, fn) => {
          if (cond) fn(proxy);
          return proxy;
        };
      }
      if (prop === "child") {
        return (c) => {
          if (c !== null && c !== undefined && c !== false) target._children.push(c);
          return proxy;
        };
      }
      if (prop === "children") {
        return (list) => {
          if (Array.isArray(list)) {
            for (const c of list) {
              if (c !== null && c !== undefined && c !== false) target._children.push(c);
            }
          }
          return proxy;
        };
      }
      return (...args) => {
        target.props[prop] = args.length === 0 ? true : args.length === 1 ? args[0] : args;
        return proxy;
      };
    },
  });
  return proxy;
}
export const div = () => makeEl("div");
export const svg = (p) => makeEl("svg", p);
export const image = (p) => makeEl("image", p);
`;

const gpuiBaseSrc = `
import { div } from "gpui-kit";
export const v_flex = () => div().flex_col();
export const h_flex = () => div().flex_row();
export const Popup = { new: (id, trigger) => trigger };
export const ScrollHandle = { new: () => ({ scroll_to_item() {}, release() {} }) };
`;

const herdrSrc = `
export const focused = () => ({ terminal: "t1", pane: "p1" });
export const terminals = () => [];
export const agents = () => [];
export const spaces = () => [];
export const shared = () => ({});
export const setShared = () => {};
export const checking = () => true;
export const home = () => "/tmp/home";
export const appHome = () => "/tmp/app";
export const props = () => ({});
export const settings = () => ({ font_family: "JetBrains Mono" });
export const theme = () => ({
  background: "#1e1e2e",
  chrome: "#181825",
  surface: "#313244",
  selected: "#45475a",
  hover: "#313244",
  border: "#45475a",
  input: "#585b70",
  raised: "#313244",
  solid: "#89b4fa",
  solid_foreground: "#11111b",
  foreground: "#cdd6f4",
  muted: "#a6adc8",
  dim: "#6c7086",
  accent: "#89b4fa",
  ansi1: "#f38ba8",
  ansi2: "#a6e3a1",
  ansi6: "#94e2d5",
});
export const window = () => ({ visible: true });
export const keys = () => [];
export const layout = () => ({});
export const writeTextFile = async () => {};
export const run = () => {};
export const exec = async () => ({ code: 0, stdout: "" });
export const hc = async () => ({ code: 0, stdout: "" });
export const closeOverlay = () => {};
export const readTextFile = async () => "";
export const watchFolder = async () => [];
export const nextCommand = async () => "";
`;

const fake = { "gpui-kit": gpuiKitSrc, "gpui-base": gpuiBaseSrc, herdr: herdrSrc };

registerHooks({
  resolve: (s, c, next) => (fake[s] ? { url: `ls-host:${s}`, shortCircuit: true } : next(s, c)),
  load: (u, c, next) => (u.startsWith("ls-host:") ? { format: "module", source: fake[u.slice(8)], shortCircuit: true } : next(u, c)),
});

const U = await import("../mod/nexus-chats/unified.js");
const { default: Chats } = await import("../mod/nexus-chats/main.js");
const { theme } = await import("herdr");

const t = theme();
const font = "JetBrains Mono";

const K = {
  MOD: "mods/nexus-chats",
  alpha: (hex, a) => `${hex}${a}`,
  withMono: (f, el) => el.font_family(f),
  programBadge: () => ({ kind: "badge", props: {}, _children: [] }),
  stop: (_v, _t, _id, el) => el,
  withFocusRing: (el) => el,
};

function findAll(node, pred, out = []) {
  if (!node || typeof node !== "object") return out;

  if (pred(node)) out.push(node);

  if (Array.isArray(node._children)) {
    for (const c of node._children) findAll(c, pred, out);
  }

  return out;
}

const findById = (root, id) => findAll(root, (n) => n.props?.id === id)[0] || null;

test("sectionLabel reserves right-aligned tabular count slot", () => {
  const sec = U.sectionLabel(t, K, "local", "Local", "12");
  const countNode = findAll(sec, (n) => n.props?.text_right === true && typeof n.props?.min_w === "number")[0];
  assert.ok(countNode, "section count must reserve right-aligned min_w");
});

test("list rows keep constant font_medium across active/inactive selection and reserve right-aligned timestamps", () => {
  const v = new Chats();
  v.init({}, { focus_handle: () => ({}) });

  const peer = {
    threadId: "t1--t2",
    peerName: "Sync Queue",
    peerAddress: "t2",
    peerProgram: "pi",
    peerProgramObj: null,
    exited: false,
    external: false,
    lastPreview: "Done",
    lastAt: Date.now() - 120_000,
    count: 3,
  };

  for (const active of [true, false]) {
    v.peerCursorId = active ? "t1--t2" : "other";
    const row = v.renderPeerRow(t, font, peer, Date.now());
    const titleNode = findAll(row, (n) => n._children?.includes("Sync Queue"))[0];
    assert.ok(titleNode, "title node missing");
    assert.equal(titleNode.props.font_medium, true, `active=${active} title must stay font_medium`);
    assert.equal(titleNode.props.font_semibold, undefined, `active=${active} title must not switch to font_semibold`);
    const tsNode = findAll(row, (n) => n._children?.includes("2m"))[0];
    assert.ok(tsNode, "timestamp node missing");
    assert.equal(tsNode.props.text_right, true);
    assert.ok(tsNode.props.min_w >= 28);
  }
});

test("threadHeader always renders chats-hdr-inspect slot (disabled when hasMessages is false)", () => {
  const view = { hot: null, inspecting: false, setHot() {}, toggleInspector() {}, jumpTo() {} };

  const baseArgs = {
    mode: "peers",
    me: { address: "t1", name: "Lead", programKey: "pi" },
    peer: { peerAddress: "t2", peerName: "Worker", peerProgram: "pi", exited: false, external: false },
    live: new Map([["t2", { address: "t2" }]]),
    onBack() {},
    onPeek() {},
  };

  const loadingHdr = U.threadHeader(view, t, font, K, { ...baseArgs, hasMessages: false });
  const loadedHdr = U.threadHeader(view, t, font, K, { ...baseArgs, hasMessages: true });

  const inspectLoading = findById(loadingHdr, "chats-hdr-inspect");
  const inspectLoaded = findById(loadedHdr, "chats-hdr-inspect");
  assert.ok(inspectLoading, "chats-hdr-inspect must remain rendered while loading");
  assert.ok(inspectLoaded, "chats-hdr-inspect must remain rendered once loaded");
  assert.equal(inspectLoading.props.on_click, undefined, "disabled inspector button must not bind on_click");
  assert.equal(typeof inspectLoaded.props.on_click, "function");
});

test("messageParagraphs locks expand chip min_w and aligns ordered list numerals", () => {
  const longOrdered = ["Check:", ...Array.from({ length: 12 }, (_, i) => `${i + 1}. item`)].join("\n");
  const collapsedView = { expandedMsgs: new Set(), toggleExpandMessage() {} };
  const expandedView = { expandedMsgs: new Set(["k1"]), toggleExpandMessage() {} };

  const collapsed = U.messageParagraphs(collapsedView, t, font, K, longOrdered, { expandKey: "k1" });
  const expanded = U.messageParagraphs(expandedView, t, font, K, longOrdered, { expandKey: "k1" });

  const chipCollapsed = findById(collapsed, "chats-expand-k1");
  const chipExpanded = findById(expanded, "chats-expand-k1");
  assert.ok(chipCollapsed && chipExpanded);
  assert.equal(chipCollapsed.props.min_w, chipExpanded.props.min_w);
  assert.ok(chipCollapsed.props.min_w >= 160);

  const numNodes = findAll(expanded, (n) => n._children?.includes("10."));
  assert.equal(numNodes.length, 1);
  assert.equal(numNodes[0].props.text_right, true);
  assert.ok(numNodes[0].props.min_w >= 20);
});

test("loading skeletons match list and thread container geometry", () => {
  const ls = U.listSkeleton(t, K);
  assert.equal(ls.props.id, "chats-list-skeleton");
  assert.equal(ls.props.px, 8);
  assert.ok(findById(ls, "chats-skel-row-0"));

  const ts = U.threadSkeleton(t, K);
  assert.equal(ts.props.id, "chats-thread-skeleton");
  assert.equal(ts.props.px, 12);
  assert.ok(findById(ts, "chats-skel-msg-0"));
});

test("incoming and outgoing message bubbles both use card backgrounds and consistent py(8) padding", () => {
  assert.equal(U.messageFill(t, K, false, false), t.surface);
  assert.equal(U.messageFill(t, K, false, true), t.selected);
  assert.equal(U.messageFill(t, K, true, false), K.alpha(t.accent, "14"));
  assert.equal(U.messageFill(t, K, true, true), K.alpha(t.accent, "30"));

  const v = new Chats();
  v.init({}, { focus_handle: () => ({}) });

  // Local stream (main-view.js)
  v.messages = [
    { id: "m1", from: "peer1", fromAddress: "t2", fromName: "Peer", text: "Hello there", ts: 1_700_000_000_000 },
    { id: "m2", from: "me1", fromAddress: "t1", fromName: "Me", text: "Hi back", ts: 1_700_000_010_000 },
  ];
  v.selMsgId = null;

  const localTree = v.renderMessages(
    t,
    font,
    { address: "t1", name: "Me" },
    { threadId: "t1--t2", myId: "me1", peerName: "Peer" },
  );

  const localIncoming = findById(localTree, "chats-lmsg-0");
  const localOutgoing = findById(localTree, "chats-lmsg-1");
  assert.ok(localIncoming && localOutgoing);
  assert.equal(localIncoming.props.bg, t.surface);
  assert.equal(localIncoming.props.py, 8);
  assert.equal(localOutgoing.props.bg, K.alpha(t.accent, "14"));
  assert.equal(localOutgoing.props.py, 8);

  // Selected incoming local message
  v.selMsgId = "m1";

  const localSelected = findById(
    v.renderMessages(t, font, { address: "t1", name: "Me" }, { threadId: "t1--t2", myId: "me1", peerName: "Peer" }),
    "chats-lmsg-0",
  );

  assert.equal(localSelected.props.bg, t.selected);

  // Remote stream (unified.js)
  v.selMsgId = null;

  const remoteMessages = [
    { id: "r1", outbound: false, from: "a1", fromName: "Alice", text: "Incoming remote", ts: 1_700_000_000_000, wakes: [] },
    { id: "r2", outbound: true, from: "me", fromName: "Me", text: "Outgoing remote", ts: 1_700_000_010_000, wakes: [] },
  ];

  const remoteTree = U.remoteStream(v, t, font, K, { id: "dm-1", type: "dm", selfName: "Me" }, remoteMessages, new Map());
  const remoteIncoming = findById(remoteTree, "chats-rmsg-0");
  const remoteOutgoing = findById(remoteTree, "chats-rmsg-1");
  assert.ok(remoteIncoming && remoteOutgoing);
  assert.equal(remoteIncoming.props.bg, t.surface);
  assert.equal(remoteIncoming.props.py, 8);
  assert.equal(remoteOutgoing.props.bg, K.alpha(t.accent, "14"));
  assert.equal(remoteOutgoing.props.py, 8);
});
