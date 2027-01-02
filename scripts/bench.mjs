#!/usr/bin/env node
// Before/after micro-benchmarks for the Chats viewer's hot paths.
//
//   node scripts/bench.mjs                 # Node (V8)
//   node scripts/bench.mjs --quickjs       # also inside Herdr's real QuickJS engine, via `herdr-app check`
//   node scripts/bench.mjs --base <ref>    # compare against another git ref (default: 04e1cf3, pre-perf)
//
// Reads ~/.local/state/herdr-chats/index.json read-only when it exists (else a synthetic index), and
// builds a synthetic 1,500-message thread under the 1 MiB read limit. Nothing is written to the store.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const args = process.argv.slice(2);
const baseRef = args.includes("--base") ? args[args.indexOf("--base") + 1] : "04e1cf3";
const withQuickJs = args.includes("--quickjs");
const storeDir = process.env.HERDR_CHATS_DIR || path.join(os.homedir(), ".local/state/herdr-chats");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "chats-bench-"));

const beforeSrc = (() => {
  try { return execFileSync("git", ["-C", ROOT, "show", `${baseRef}:mod/nexus-chats/model.js`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); }
  catch { return execFileSync("git", ["-C", ROOT, "show", `${baseRef}:mod/chats/model.js`], { encoding: "utf8" }); }
})();

const afterSrc = fs.readFileSync(path.join(ROOT, "mod/nexus-chats/model.js"), "utf8");

// ---- data -------------------------------------------------------------------------------------
function syntheticIndex() {
  const threads = {};
  const agents = {};

  for (let i = 0; i < 700; i++) {
    const a = `t${(i % 60).toString(36)}@${1000 + i}`;
    const b = `t${((i * 7) % 60 + 60).toString(36)}@${5000 + i}`;
    agents[a] = { id: a, address: a.split("@")[0], fgPid: 1000 + i, name: `Agent ${i}`, program: "pi" };
    agents[b] = { id: b, address: b.split("@")[0], fgPid: 5000 + i, name: `Worker ${i}`, program: "claude" };
    const id = [a, b].sort().join("--");
    threads[id] = { id, a: [a, b].sort()[0], b: [a, b].sort()[1], count: 5, lastAt: 1_700_000_000_000 + i * 1000, lastFrom: b, lastPreview: `[slug-${i}] done Worker: shipped ${i}` };
  }

  return JSON.stringify({ version: 1, updatedAt: Date.now(), agents, threads });
}

const rawIndex = (() => {
  try { return fs.readFileSync(path.join(storeDir, "index.json"), "utf8"); } catch { return syntheticIndex(); }
})();

const SAMPLE = [
  "[perf-chats] done Worker: incremental JSONL reads landed.\n\n- parse only appended lines\n- singleflight reloads\n- visibility gating\n\nNext:\n1. report\n2. commit",
  "Can you check /tmp/shot.png and tell me if the header aligns? @lead thanks",
  "[reply agent-infra task:chats-perf status:done] All green. " + "Long body line with detail. ".repeat(30),
  "ok",
  "Summary:\nThe store grew to 700 threads.\n- index.json 474 KB\n- largest thread 787 KB\n" + "More context here. ".repeat(12),
];

const lines = [];

for (let i = 0; i < 1500; i++) {
  const from = i % 3 === 0 ? "t1@100" : "t2@200";
  lines.push(JSON.stringify({ id: `m${i}`, ts: 1_700_000_000_000 + i * 45_000, from, to: from === "t1@100" ? "t2@200" : "t1@100", fromAddress: from.split("@")[0], kind: "message", text: SAMPLE[i % SAMPLE.length] }));
}

const rawThread = `${lines.join("\n")}\n`;
const appendLine = `${JSON.stringify({ id: "m-new", ts: 1_700_000_000_000 + 1500 * 45_000, from: "t1@100", to: "t2@200", kind: "message", text: "one more" })}\n`;

// Busiest focus address in the index, and a live map with the 40 most recently active terminals.
const idxObj = JSON.parse(rawIndex);
const counts = new Map();
const recent = [];

for (const t of Object.values(idxObj.threads || {})) {
  if (!t?.a || !t?.b) continue;

  for (const id of [t.a, t.b]) {
    const addr = id.split("@")[0];
    counts.set(addr, (counts.get(addr) || 0) + 1);
    recent.push([t.lastAt || 0, id]);
  }
}

const focus = [...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] || "t1";

recent.sort((x, y) => y[0] - x[0]);

const liveEntries = [];
const seenAddr = new Set();

for (const [, id] of recent) {
  const addr = id.split("@")[0];

  if (seenAddr.has(addr)) continue;
  seenAddr.add(addr);
  const stored = idxObj.agents?.[id] || {};
  liveEntries.push([addr, { address: addr, name: stored.name || addr, title: stored.name || addr, status: "idle", isShell: false, isAgent: true, turn: null, sessionId: stored.sessionId || null, fgPid: stored.fgPid || null, programKey: stored.program || "pi", program: null, labels: null }]);

  if (liveEntries.length >= 40) break;
}

if (!seenAddr.has(focus)) liveEntries.push([focus, { address: focus, name: focus, title: focus, status: "idle", isShell: false, isAgent: true, programKey: "pi" }]);

const seen = {};

for (const t of Object.values(idxObj.threads || {}).slice(0, 132)) seen[t.id] = t.lastAt;

const DATA = { rawIndex, rawThread, appendLine, focus, liveEntries, seen };

// ---- benchmark body (runs unchanged in Node and QuickJS) -----------------------------------------
const BENCH_BODY = String.raw`
// Mean of at least 3 runs, more while under minMs. Herdr stops one host call after ~1 s, so QuickJS uses a small budget.
function timeIt(fn, minMs, minRuns = 3) {
  let n = 0;
  const t0 = performance.now();
  let el = 0;
  while (n < minRuns || el < minMs) { fn(); n++; el = performance.now() - t0; }
  return el / n;
}
const CASES = ["parseIndex", "threadAppend", "threadUnchanged", "threadColdOpen", "renderThread", "renderThreadFirstPaint", "renderList"];
// side: "both", or "before" / "after" alone (QuickJS runs each side in its own host call).
function runCase(name, B, A, D, minMs, side = "both", minRuns = 3) {
  const live = new Map(D.liveEntries);
  const r = (x) => Math.round(x * 1000) / 1000;
  const both = (fb, fa, warmAfter = false) => (warmAfter && fa(), {
    before: fb && side !== "after" ? r(timeIt(fb, minMs, minRuns)) : null,
    after: side !== "before" ? r(timeIt(fa, minMs, minRuns)) : null,
  });
  if (name === "parseIndex") return both(() => B.parseIndex(D.rawIndex), () => A.parseIndex(D.rawIndex));
  const grown = D.rawThread + D.appendLine;
  const needPrev = name !== "threadColdOpen" && !(name === "threadAppend" && side === "before");
  const prev = needPrev ? A.nextThreadEntry(null, D.rawThread, {}) : null;
  // One appended line on an open 1,500-message thread: re-parse everything vs parse only the tail.
  if (name === "threadAppend") return both(() => B.parseThread(grown, "/Users/x"), () => A.nextThreadEntry(prev, grown, {}));
  // Before compared the whole raw string with the cached one; after compares length + a 256-char probe.
  if (name === "threadUnchanged") { const copy = (D.rawThread + " ").slice(0, -1); return both(() => copy === D.rawThread, () => A.nextThreadEntry(prev, copy, {})); }
  if (name === "threadColdOpen") return both(() => B.parseThread(D.rawThread, "/Users/x"), () => A.nextThreadEntry(null, D.rawThread, {}));

  const iB = B.parseIndex(D.rawIndex);
  const iA = name === "renderList" || name.startsWith("renderThread") ? A.parseIndex(D.rawIndex) : null;
  const memo = new Map();
  const memoize = (n, key, f) => { const h = memo.get(n); if (h && h.key === key) return h.value; const v = f(); memo.set(n, { key, value: v }); return v; };
  if (name === "renderList") {
    // My Computer list render: sections + list-row previews. After is measured warm (steady-state re-render).
    const warm = side !== "before";
    return both(() => {
      const sec = B.computerSections(iB, live, D.seen, { filter: "all", focusAddress: D.focus });
      for (const row of B.flattenSections(sec, true)) B.cleanPreview(row.preview);
    }, () => {
      const lk = A.liveFingerprint(live);
      const sk = A.seenFingerprint(D.seen);
      const sec = memoize("sections", "1|all|" + lk + "|" + sk, () => A.computerSections(iA, live, D.seen, { filter: "all", focusAddress: D.focus }));
      for (const row of A.flattenSections(sec, true)) A.cleanPreviewMemo(row.preview);
    }, warm);
  }
  // Derived data one render of an open thread computes (peers, 80 visible messages, expand hint).
  const msgsA = prev.messages;
  const msgsB = msgsA.map((m) => ({ ...m })); // same messages, separate objects (no shared memo)
  const renderBefore = () => {
    B.peersForAgent(iB, D.focus, live, D.seen);
    const { visible } = B.windowMessages(msgsB, 80);
    B.annotateMessageBursts(visible, B.dayBounds(Date.now()));
    for (const m of visible) {
      const p = B.parseStructuredMessage(m.text);
      const body = p.structured ? p.body : m.text;
      B.clipLongMessage(body); // the expand-key check in renderMessages
      const c = B.clipLongMessage(body); // messageParagraphs
      B.parseMessageBlocks(c.truncated ? c.preview : c.full);
    }
    msgsB.some((m) => { const p = m.text ? B.parseStructuredMessage(m.text) : null; return B.clipLongMessage(p?.structured ? p.body : (m.text || "")).truncated; });
  };
  const anyExp = (visible) => visible.some((m) => Boolean(m.text) && A.messageView(m).clip.truncated);
  let ann = null;
  let exp = null;
  const renderAfter = () => {
    const lk = A.liveFingerprint(live);
    const sk = A.seenFingerprint(D.seen);
    memoize("peers", "1|" + D.focus + "|" + lk + "|" + sk, () => A.peersForAgent(iA, D.focus, live, D.seen));
    if (!ann || ann.m !== msgsA) { const { visible } = A.windowMessages(msgsA, 80); ann = { m: msgsA, visible, a: A.annotateMessageBursts(visible, A.dayBounds(Date.now())) }; }
    for (const m of ann.visible) A.messageView(m).blocks(false);
    if (!exp || exp.m !== ann.visible) exp = { m: ann.visible, v: anyExp(ann.visible) };
  };
  if (name === "renderThread") { if (side !== "before") renderAfter(); return both(renderBefore, renderAfter); } // steady state: memo warm
  // After, first paint of a freshly parsed thread: no memo, no per-message views yet.
  if (name === "renderThreadFirstPaint") {
    // Fresh message objects per run, built outside the timer, so every per-message memo starts cold.
    const pool = Array.from({ length: side === "before" ? 0 : (minMs ? 64 : 4) }, () => msgsA.map((m) => ({ ...m })));
    let k = 0;
    return both(renderBefore, () => {
      memo.clear(); ann = null; exp = null;
      const fresh = pool[k++ % pool.length];
      const { visible } = A.windowMessages(fresh, 80);
      A.annotateMessageBursts(visible, A.dayBounds(Date.now()));
      for (const m of visible) A.messageView(m).blocks(false);
      anyExp(visible);
      A.peersForAgent(iA, D.focus, live, D.seen);
    });
  }
  throw new Error("unknown case " + name);
}
function runBench(B, A, D, minMs) {
  const out = {};
  for (const c of CASES) out[c] = runCase(c, B, A, D, minMs);
  return out;
}
`;

// ---- Node ---------------------------------------------------------------------------------------
fs.writeFileSync(path.join(work, "before.mjs"), beforeSrc);

fs.writeFileSync(path.join(work, "after.mjs"), afterSrc);

const B = await import(pathToFileURL(path.join(work, "before.mjs")).href);
const A = await import(pathToFileURL(path.join(work, "after.mjs")).href);

// eslint-disable-next-line no-new-func
const runBench = new Function(`${BENCH_BODY}; return runBench;`)();
const node = runBench(B, A, DATA, 300);

const fmt = (res, engine) => {
  const rows = [];

  for (const [k, v] of Object.entries(res)) {
    const speed = v.before && v.after ? `${(v.before / v.after).toFixed(1)}x` : "";
    rows.push(`| ${engine} | ${k} | ${v.before ?? "—"} | ${v.after} | ${speed} |`);
  }

  return rows.join("\n");
};

console.log(`index.json ${DATA.rawIndex.length} B, thread ${DATA.rawThread.length} B / 1500 messages, focus ${DATA.focus}, ${DATA.liveEntries.length} live terminals\n`);

console.log("| engine | path | before ms | after ms | speedup |\n|---|---|---|---|---|");

console.log(fmt(node, "node"));

// ---- QuickJS (Herdr's mod engine), through `herdr-app check` --------------------------------------
if (withQuickJs) {
  const mod = path.join(work, "qjs");
  fs.mkdirSync(mod, { recursive: true });
  fs.writeFileSync(path.join(mod, "mod.json"), JSON.stringify({ place: "none", title: "chats-bench" }));
  fs.writeFileSync(path.join(mod, "before.js"), beforeSrc);
  fs.writeFileSync(path.join(mod, "after.js"), afterSrc);
  fs.writeFileSync(path.join(mod, "data.js"), `export const DATA = ${JSON.stringify(DATA)};\n`);
  const res = {};
  const heavy = new Set(["threadAppend", "threadColdOpen", "parseIndex"]);

  // Herdr interrupts one host call after ~1 s, so each case gets its own `herdr-app check` run.
  for (const c of ["parseIndex", "threadAppend", "threadUnchanged", "threadColdOpen", "renderThread", "renderThreadFirstPaint", "renderList"]) for (const side of ["before", "after"]) {
    fs.writeFileSync(path.join(mod, "main.js"), `import { View, div } from "gpui-kit";
import * as B from "./before.js";
import * as A from "./after.js";
import { DATA } from "./data.js";
${BENCH_BODY}
export default class Bench extends View {
  init() { throw new Error("BENCH_RESULT " + JSON.stringify(runCase(${JSON.stringify(c)}, B, A, DATA, 0, ${JSON.stringify(side)}, ${heavy.has(c) ? 1 : 3})) + " BENCH_END"); }
  render() { return div(); }
}
`);
    let out = "";

    try {
      out = execFileSync("herdr-app", ["check", mod], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
    } catch (e) {
      out = `${e.stdout || ""}${e.stderr || ""}`;
    }

    const m = /BENCH_RESULT (.*?) BENCH_END/s.exec(out);

    if (m) res[c] = { ...res[c], [side]: JSON.parse(m[1])[side] };
    else { console.error(`QuickJS ${c} ${side}: no result (${/interrupted/.test(out) ? "interrupted by the ~1 s host-call limit" : out.slice(-400)})`); process.exitCode = 1; }
  }

  console.log(fmt(res, "quickjs"));
}

fs.rmSync(work, { recursive: true, force: true });
