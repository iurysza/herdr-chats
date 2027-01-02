// What Chats tells herdr-ctl: the real main.js view on a fake host that throws on anything that would change something.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { parseIndex, threadElements } from "../mod/nexus-chats/model.js";

const host = globalThis.__host = { shared: {}, focused: { terminal: "t1" }, terminals: [], agents: [], spaces: [{ id: "sp1", active: true }], files: new Map() };
const reads = ["focused", "terminals", "agents", "spaces"].map((n) => `export const ${n} = () => globalThis.__host.${n};`).join("\n");
const banned = ["setShared", "run", "exec", "hc", "closeOverlay", "readTextFile", "watchFolder", "nextCommand", "layout"].map((n) => `export const ${n} = () => { throw new Error("not a read: ${n}"); };`).join("\n");

const fake = {
  "gpui-kit": "export class View {}\nexport const div = null, svg = null, image = null;",
  "gpui-base": "export const v_flex = null, h_flex = null, Popup = null, ScrollHandle = { new: () => ({}) };",
  herdr: `${reads}\n${banned}\nexport const shared = (k) => globalThis.__host.shared[k], checking = () => true, home = () => "/h", appHome = () => "/a", props = () => ({}), settings = () => ({}), theme = () => ({}), window = () => ({}), keys = () => [];
export const writeTextFile = async (p, t) => { globalThis.__host.files.set(p, t); };`,
};

registerHooks({
  resolve: (s, c, next) => (fake[s] ? { url: `host:${s}`, shortCircuit: true } : next(s, c)),
  load: (u, c, next) => (u.startsWith("host:") ? { format: "module", source: fake[u.slice(5)], shortCircuit: true } : next(u, c)),
});

const { default: Chats } = await import("../mod/nexus-chats/main.js");
const { uiSurface } = await import("../mod/nexus-chats/ui-surface.js");

const SECRET = "BODY-do-not-show";
const pair = (id, b, lastAt) => ({ id, a: "t1", b, aAddress: "t1", bAddress: b, lastAt, count: 2, lastPreview: SECRET, lastText: SECRET });
const threads = { one: pair("one", "t2", 10), two: pair("two", "t3", 20), other: { ...pair("other", "t9", 30), a: "t8", aAddress: "t8" }, dm: { id: "dm", type: "dm", peerName: SECRET, lastPreview: SECRET, lastAt: 40 } };
const agent = (address, space = "sp1") => ({ address, space, status: "idle", app: "pi", program: { key: "pi", agent: true } });

function view(more = {}) {
  host.shared = {}; host.focused = { terminal: "t1" };
  host.agents = [agent("t1"), agent("t2"), agent("t3"), agent("t8", "sp2"), agent("t9", "sp2")];
  host.terminals = host.agents.map((a) => ({ address: a.address, status: "idle", program: a.program }));
  const v = new Chats();
  v.init({}, { focus_handle: () => ({}) });

  return Object.assign(v, { index: parseIndex(JSON.stringify({ version: 1, threads })), indexGen: 1, lastRawIdx: "x", lastAgent: "t1" }, more);
}

/** Everything but the derived-data memo. */
const state = (v) => JSON.stringify(Object.entries(v).filter(([k]) => k !== "memo").map(([k, x]) => [k, x instanceof Map || x instanceof Set ? [...x] : x]));
const rows = (r) => r.elements.map((e) => [e.label, e.value]);

test("the open thread is the one drawn, and nothing changes by asking", () => {
  const v = view({ selectedThreadId: "two", showAll: false, loadedThreadId: "two" }), before = state(v);
  const r = v.uiRead();
  assert.equal(r.pending, false);
  assert.deepEqual(rows(r).find((x) => x[1]), ["two", true]);
  assert.deepEqual(rows(r).map((x) => x[0]).sort(), ["one", "two"]);
  assert.ok(r.elements.every((e) => !e.act && !e.fill));
  assert.equal(state(v), before);
});

test("the last thread picked is the answer, and it is pending until that one has loaded", () => {
  const v = view({ selectedThreadId: "two", showAll: false, loadedThreadId: "one" });
  assert.equal(v.uiRead().pending, true);
  v.loadedThreadId = "two"; v.refreshing.set("two", false);
  assert.equal(v.uiRead().pending, true, "its file is still being read");
  v.refreshing.delete("two"); v.refreshing.set("one", false);
  assert.equal(v.uiRead().pending, false, "a late read of the thread left behind doesn't matter");
});

test("a list has no open thread, and a jump or focus change not yet followed is pending", () => {
  const v = view({ showAll: true });
  assert.ok(v.uiRead().elements.every((e) => e.value === false));
  assert.match(v.uiRead().info, /no thread is open/);
  host.shared["chats.jump"] = { n: 5, at: Date.now(), agent: "t1", threadId: "one" };
  assert.equal(v.uiRead().pending, true);
  v.lastJumpN = 5; assert.equal(v.uiRead().pending, false);
  host.focused = { terminal: "t2" }; assert.equal(v.uiRead().pending, true);
});

test("other projects' threads and remote ones are counted, not named; no message text anywhere", () => {
  const v = view({ scope: "computer", localOpen: true });
  v.scope = v.currentScope() === "computer" ? "computer" : v.scope;
  const r = v.uiRead(), said = JSON.stringify(r);
  assert.deepEqual(rows(r).map((x) => x[0]).sort(), ["one", "two"]);
  assert.match(r.info, /2 outside this project/);

  for (const hidden of [SECRET, "other", "dm", "t8", "t9"]) assert.ok(!said.includes(`"${hidden}`) && !said.includes(SECRET), hidden);
  v.openId = "other";
  assert.match(v.uiRead().info, /the open thread is outside this project/);
  assert.ok(!JSON.stringify(v.uiRead()).includes("thread:other"));
});

test("a side that has gone is marked, and an unknown thread is not named", () => {
  const r = threadElements({ threads, ids: ["one", "ghost"], here: ["t1"], live: new Map([["t1", {}]]) });
  assert.deepEqual([r.elements.map((e) => e.detail), r.outside], [["t1 ↔ t2 (gone)"], 1]);
});

test("a snap through the command is answered in the caller's folder and nowhere else", async () => {
  const v = view({ selectedThreadId: "two", showAll: false, loadedThreadId: "two" }), dir = "/private/tmp/herdr-ctl-501/s-1";
  uiSurface({ mod: "nexus-chats", read: () => v.uiRead() })("ui:" + encodeURIComponent(JSON.stringify({ v: 1, op: "snap", dir })), {});
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([...host.files.keys()].map((p) => p.slice(0, p.lastIndexOf("/"))), [dir]);
  const said = JSON.parse([...host.files.values()][0]);
  assert.deepEqual(said.elements.filter((e) => e.value).map((e) => [e.key, e.can]), [["thread:two", undefined]]);
});
