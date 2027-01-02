// The real main.js view on a fake host that can read files: what the panel falls back to when something is missing.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const host = globalThis.__viewerHost = { read: async () => null, exec: async () => ({ code: 1, stdout: "", stderr: "" }) };

const fake = {
  "gpui-kit": "export class View {}\nexport const div = null, svg = null, image = null;",
  "gpui-base": "export const v_flex = null, h_flex = null, Popup = null, ScrollHandle = { new: () => ({}) };",
  herdr: `const h = globalThis.__viewerHost;
export const readTextFile = (p) => h.read(p), exec = (c, a) => h.exec(c, a);
export const focused = () => ({ terminal: "t1", pane: "p1" }), checking = () => true, home = () => "/h", appHome = () => "/a";
export const terminals = () => ["t1", "t2", "t3"].map((address) => ({ address, status: "idle", program: { key: "pi", agent: true } }));
export const agents = () => [], spaces = () => [], keys = () => [], layout = () => null;
export const props = () => ({}), settings = () => ({}), theme = () => ({}), window = () => ({}), shared = () => undefined;
export const setShared = () => {}, run = () => {}, closeOverlay = () => {}, writeTextFile = async () => {};
export const hc = async () => ({ code: 1 }), watchFolder = async () => [], nextCommand = async () => "";`,
};

registerHooks({
  resolve: (s, c, next) => (fake[s] ? { url: `viewer-host:${s}`, shortCircuit: true } : next(s, c)),
  load: (u, c, next) => (u.startsWith("viewer-host:") ? { format: "module", source: fake[u.slice(12)], shortCircuit: true } : next(u, c)),
});

const { default: Chats } = await import("../mod/nexus-chats/main.js");

const pair = (b, lastAt) => ({ id: `t1--${b}`, a: "t1", b, aAddress: "t1", bAddress: b, lastAt, count: 1 });
const INDEX = JSON.stringify({ version: 1, threads: { "t1--t2": pair("t2", 10), "t1--t3": pair("t3", 20) } });
const cx = { notify() {} };

function view() {
  const v = new Chats();
  v.init({}, { focus_handle: () => ({}) });

  return v;
}

const threadIds = (v) => Object.keys(v.index.threads);

test("an index past readTextFile's 1 MiB limit is still read", async () => {
  const v = view();
  host.read = async () => { throw new Error("file exceeds 1 MiB"); };

  host.exec = async (cmd, args) => (cmd === "cat" && args.at(-1) === "/h/.local/state/herdr-chats/index.json" ? { code: 0, stdout: INDEX, stderr: "" } : { code: 1, stdout: "", stderr: "" });
  await v.reloadIndex(cx);
  assert.deepEqual(threadIds(v), ["t1--t2", "t1--t3"]);
});

test("an index readTextFile cuts short at 1 MiB is read in full instead", async () => {
  const v = view();
  const full = JSON.stringify({ ...JSON.parse(INDEX), pad: "é".repeat(600 * 1024) });
  host.read = async () => Buffer.from(full).subarray(0, 1024 * 1024).toString();
  host.exec = async (cmd) => (cmd === "cat" ? { code: 0, stdout: full, stderr: "" } : { code: 1, stdout: "", stderr: "" });
  await v.reloadIndex(cx);
  assert.deepEqual(threadIds(v), ["t1--t2", "t1--t3"]);
});

test("an index that can't be read for a moment leaves the chats on screen, and a deleted one clears them", async () => {
  const v = view();
  host.read = async () => INDEX;
  await v.reloadIndex(cx);
  host.read = async () => { throw new Error("busy"); };

  host.exec = async () => { throw new Error("busy"); };

  await v.reloadIndex(cx);
  assert.deepEqual(threadIds(v), ["t1--t2", "t1--t3"]);
  host.read = async () => null;
  await v.reloadIndex(cx);
  assert.deepEqual(threadIds(v), []);
});

test("a thread that is not among the agent's peers shows the list, not an empty panel", async () => {
  const v = view();
  host.read = async () => INDEX;
  await v.reloadIndex(cx);
  Object.assign(v, { selectedThreadId: "t1@9--t2@8", showAll: false });
  const shown = v.shownView({ live: v.liveSnapshot(), seen: v.seenSnapshot() });
  assert.equal(shown.activePeer, null);
  assert.equal(shown.showPeerList, true);
});
