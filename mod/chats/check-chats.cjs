const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Load ESM model.js in plain Node CJS (same pattern as herdr-mentions/check-mentions.cjs).
const src = fs.readFileSync(path.join(__dirname, "model.js"), "utf8")
  .replace(/^export\s+(?=(?:async\s+)?function|const|let|var)/gm, "");
const exportsObj = {};
const fn = new Function(
  "exports",
  `${src}\nObject.assign(exports, { addressOfParticipant, pidOfParticipant, normalizeProgram, isExternalBot, botIconFor, probePidFromHcInfo, participantMatchesLive, pairIdFor, parseIndex, parseThread, extractInlineImages, windowMessages, dayBounds, formatDayFast, peersForAgent, chatSummaryForAgent, parseChatLink, formatBytes, harnessGlyph, chordHeld });`,
);
fn(exportsObj);

const {
  addressOfParticipant,
  pidOfParticipant,
  normalizeProgram,
  isExternalBot,
  botIconFor,
  probePidFromHcInfo,
  participantMatchesLive,
  pairIdFor,
  parseIndex,
  parseThread,
  extractInlineImages,
  windowMessages,
  dayBounds,
  formatDayFast,
  peersForAgent,
  chatSummaryForAgent,
  parseChatLink,
  formatBytes,
  harnessGlyph,
  chordHeld,
} = exportsObj;

// 1. parseThread merges recent hc put onto following message from same sender.
const rawThread = [
  JSON.stringify({ id: "1", ts: 10_000, from: "t12@101", to: "t14@202", kind: "put", attachment: { path: "/tmp/a.png", name: "a.png", size: 2048, isImage: true } }),
  JSON.stringify({ id: "2", ts: 12_000, from: "t12@101", to: "t14@202", kind: "message", text: "See screenshot" }),
  JSON.stringify({ id: "3", ts: 40_000, from: "t14@202", to: "t12@101", kind: "put", attachment: { path: "/tmp/b.log", name: "b.log", size: 512, isImage: false } }),
].join("\n");

const parsed = parseThread(rawThread);
assert.equal(parsed.length, 2);
assert.equal(parsed[0].text, "See screenshot");
assert.equal(parsed[0].attachments.length, 1);
assert.equal(parsed[0].attachments[0].name, "a.png");
assert.equal(parsed[1].attachments[0].name, "b.log");

// 2. Participant ID helpers & instance-scoped matching.
assert.equal(addressOfParticipant("t1gx@91174"), "t1gx");
assert.equal(addressOfParticipant("t1gx"), "t1gx");
assert.equal(pidOfParticipant("t1gx@91174"), 91174);
assert.equal(pidOfParticipant("t1gx"), null);
assert.equal(normalizeProgram("antigravity"), "agy");
assert.equal(normalizeProgram("zsh"), "shell");

const storedAgy = { address: "t1gx", fgPid: 91174, name: "Agy Agent", program: "agy", turn: 5, sessionId: "sess-1" };
// Same PID & program matches.
assert.equal(
  participantMatchesLive("t1gx@91174", storedAgy, { isShell: false, isAgent: true, fgPid: 91174, programKey: "antigravity", turn: 7, sessionId: "sess-1" }),
  true,
);
// Exited to plain shell never matches.
assert.equal(
  participantMatchesLive("t1gx@91174", storedAgy, { isShell: true, isAgent: false, fgPid: null, programKey: "zsh", turn: 5 }),
  false,
);
// Different harness in the same tab never matches.
assert.equal(
  participantMatchesLive("t1gx@91174", storedAgy, { isShell: false, isAgent: true, fgPid: null, programKey: "pi", turn: 10 }),
  false,
);
// Same harness restarted with a new PID never matches.
assert.equal(
  participantMatchesLive("t1gx@91174", storedAgy, { isShell: false, isAgent: true, fgPid: 99999, programKey: "agy", turn: 10 }),
  false,
);
// Fresh session with lower turn count never matches.
assert.equal(
  participantMatchesLive("t1gx@91174", storedAgy, { isShell: false, isAgent: true, fgPid: null, programKey: "agy", turn: 1 }),
  false,
);
// Different session ID never matches.
assert.equal(
  participantMatchesLive("t1gx@91174", storedAgy, { isShell: false, isAgent: true, fgPid: 91174, programKey: "agy", turn: 7, sessionId: "sess-2" }),
  false,
);

// 3. peersForAgent + chatSummaryForAgent with instance-scoped participants.
const idx = parseIndex(JSON.stringify({
  version: 1,
  updatedAt: 5000,
  agents: {
    "t12@101": { id: "t12@101", address: "t12", fgPid: 101, name: "Lead", program: "pi", turn: 4 },
    "t14@202": { id: "t14@202", address: "t14", fgPid: 202, name: "Reviewer", program: "claude", turn: 2 },
    "t23@303": { id: "t23@303", address: "t23", fgPid: 303, name: "Build", program: "codex", turn: 1 },
  },
  threads: {
    "t12@101--t14@202": { id: "t12@101--t14@202", a: "t12@101", b: "t14@202", aAddress: "t12", bAddress: "t14", count: 4, lastAt: 5000, lastFrom: "t14@202", lastPreview: "Looks good" },
    "t12@101--t23@303": { id: "t12@101--t23@303", a: "t12@101", b: "t23@303", aAddress: "t12", bAddress: "t23", count: 2, lastAt: 3000, lastFrom: "t12@101", lastPreview: "Run tests" },
    "human--t12@101": { id: "human--t12@101", a: "human", b: "t12@101", aAddress: "human", bAddress: "t12", count: 11, lastAt: 9000, lastFrom: "human", lastPreview: "Direct human send" },
  },
}));

const live = new Map([
  ["t12", { address: "t12", title: "Lead", status: "idle", isShell: false, isAgent: true, fgPid: 101, programKey: "pi", turn: 5 }],
  ["t14", { address: "t14", title: "Diff Reviewer", status: "working", isShell: false, isAgent: true, fgPid: 202, programKey: "claude", turn: 3 }],
  // t23 exited to zsh: surviving peer t12 must still see frozen "Build" + exited:true!
  ["t23", { address: "t23", title: "me@mac:~/repo", status: null, isShell: true, isAgent: false, fgPid: null, programKey: "zsh", turn: 1 }],
]);

const peers = peersForAgent(idx, "t12", live, {});
assert.equal(peers.length, 2);
assert.equal(peers[0].peerAddress, "t14");
assert.equal(peers[0].peerName, "Diff Reviewer");
assert.equal(peers[0].exited, false);
assert.equal(peers[0].unread, true);
assert.equal(peers[1].peerAddress, "t23");
assert.equal(peers[1].peerName, "Build"); // frozen stored name, NOT "me@mac:~/repo"!
assert.equal(peers[1].peerProgram, "codex"); // frozen stored program, NOT "zsh"!
assert.equal(peers[1].exited, true);
assert.equal(peers[1].unread, false);

// Focusing the exited shell t23 returns 0 peers and 0 summary.
assert.deepEqual(peersForAgent(idx, "t23", live, {}), []);
assert.deepEqual(chatSummaryForAgent(idx, "t23", {}, live.get("t23")), { peers: 0, unread: 0, latestThreadId: null });

// Launching a brand-new agent in t12 (new PID 999) sees 0 stale peers!
const liveRestarted = new Map([
  ["t12", { address: "t12", title: "Fresh Pi", status: "idle", isShell: false, isAgent: true, fgPid: 999, programKey: "pi", turn: 1 }],
  ["t14", live.get("t14")],
]);
assert.deepEqual(peersForAgent(idx, "t12", liveRestarted, {}), []);
assert.deepEqual(chatSummaryForAgent(idx, "t12", {}, liveRestarted.get("t12")), { peers: 0, unread: 0, latestThreadId: null });
// Meanwhile t14 still keeps its archived thread with the exited t12@101, frozen as "Lead" (NOT "Fresh Pi").
const t14Peers = peersForAgent(idx, "t14", liveRestarted, {});
assert.equal(t14Peers.length, 1);
assert.equal(t14Peers[0].peerName, "Lead");
assert.equal(t14Peers[0].exited, true);

const summary = chatSummaryForAgent(idx, "t12", {}, live.get("t12"));
assert.deepEqual(summary, { peers: 2, unread: 1, latestThreadId: "t12@101--t14@202" });
const summarySeen = chatSummaryForAgent(idx, "t12", { "t12@101--t14@202": 5000 }, live.get("t12"));
assert.deepEqual(summarySeen, { peers: 2, unread: 0, latestThreadId: "t12@101--t14@202" });

// 4. parseChatLink handles both custom URL and thread file path.
assert.deepEqual(parseChatLink({ kind: "url", url: "herdr-chat://t14/t12" }), { threadId: "t12--t14", from: "t14", to: "t12" });
assert.deepEqual(parseChatLink({ kind: "file", path: "/Users/me/.local/state/herdr-chats/threads/t12@101--t14@202.jsonl" }), { threadId: "t12@101--t14@202", from: null, to: null });
assert.equal(parseChatLink({ kind: "url", url: "https://example.com" }), null);

// 5. helpers, inline images, dayBounds, windowing
assert.equal(formatBytes(2048), "2 KB");
assert.equal(harnessGlyph("pi").text, "π");
assert.deepEqual(harnessGlyph("grokbot"), { text: "G", tone: "ansi6" });
assert.deepEqual(harnessGlyph("grokbot:hal"), { text: "HA", tone: "ansi6" });
assert.deepEqual(harnessGlyph("grokbot:seek-deep"), { text: "SD", tone: "ansi6" });
assert.equal(botIconFor("grokbot"), "mods/chats/icons/grokbot.png");
assert.equal(botIconFor("grokbot:hal"), null);
assert.equal(botIconFor("pi"), null);
assert.equal(botIconFor(null), null);
assert.equal(fs.existsSync(path.join(__dirname, "icons/grokbot.png")), true);

// 5b. probePidFromHcInfo distinguishes direct-exec agents (fg === pid) from exited plain shells.
assert.equal(
  probePidFromHcInfo({ pid: 40640, foreground: { pid: 40865, name: "node" }, status: { app: "pi" } }),
  40865,
);
assert.equal(
  probePidFromHcInfo({ pid: 85288, foreground: { pid: 85288, name: "node" }, argv: ["pi", "--approve"], status: { app: "pi" } }),
  null,
);
assert.equal(
  probePidFromHcInfo({ pid: 900, foreground: { pid: 900, name: "zsh" }, argv: ["/bin/zsh"], status: null }),
  0,
);
assert.equal(
  probePidFromHcInfo({ pid: 40640, foreground: { pid: 40640, name: "zsh" }, labels: { "pi.session.file": "/stale.jsonl" }, status: null }),
  0,
);

// 5c. External bot peers show as external (not exited) on direct-exec bridge sessions.
const botIdx = parseIndex(JSON.stringify({
  version: 1,
  updatedAt: 9000,
  agents: {
    t1tr: { id: "t1tr", address: "t1tr", fgPid: null, name: "grokbot-bridge", program: "pi", turn: 5 },
    grokbot: { id: "grokbot", address: "grokbot", fgPid: null, name: "Grok Bot", program: "grokbot" },
    hal: { id: "hal", address: "hal", fgPid: null, name: "HAL", program: "grokbot:hal" },
  },
  threads: {
    "grokbot--t1tr": { id: "grokbot--t1tr", a: "grokbot", b: "t1tr", aAddress: "grokbot", bAddress: "t1tr", count: 2, lastAt: 8000, lastFrom: "grokbot", lastPreview: "[t1] hi" },
    "hal--t1tr": { id: "hal--t1tr", a: "hal", b: "t1tr", aAddress: "hal", bAddress: "t1tr", count: 1, lastAt: 9000, lastFrom: "hal", lastPreview: "[jh1] scan" },
  },
}));
const bridgeLive = new Map([
  ["t1tr", { address: "t1tr", title: "grokbot-bridge", status: "done", isShell: false, isAgent: true, fgPid: null, programKey: "pi", turn: 6 }],
]);
const bridgePeers = peersForAgent(botIdx, "t1tr", bridgeLive, {});
assert.equal(bridgePeers.length, 2);
assert.equal(bridgePeers[0].peerAddress, "hal");
assert.equal(bridgePeers[0].peerName, "HAL");
assert.equal(bridgePeers[0].external, true);
assert.equal(bridgePeers[0].exited, false);
assert.equal(bridgePeers[0].status, "external");
assert.equal(bridgePeers[1].peerAddress, "grokbot");
assert.equal(bridgePeers[1].external, true);
assert.equal(bridgePeers[1].exited, false);
assert.equal(pairIdFor("t14", "t12"), "t12--t14");
const imgs = extractInlineImages("Check ~/shot.png and /tmp/diff.webp please", "/Users/me");
assert.equal(imgs.length, 2);
assert.equal(imgs[0].path, "/Users/me/shot.png");
assert.equal(imgs[1].path, "/tmp/diff.webp");

// Inline image extraction must ignore relative paths and URLs, and accept sentence-ending periods.
assert.deepEqual(
  extractInlineImages("Edit mod/chats/icons/grokbot.png and shots/report-light.png and verify-1/2.png", "/Users/me"),
  [],
);
assert.deepEqual(
  extractInlineImages("See https://example.com/a/b.png, //cdn.example.com/c.png, file:///tmp/d.png and /tmp/a.png.bak", "/Users/me"),
  [],
);
assert.deepEqual(
  extractInlineImages(
    "Visible in ~/dev/center-footer.png. Stills: /Users/me/tour-qa-fixes.png. Also (`/tmp/a.png`,\"/tmp/b.jpg\",/tmp/c.gif)",
    "/Users/me",
  ).map((x) => x.path),
  ["/Users/me/dev/center-footer.png", "/Users/me/tour-qa-fixes.png", "/tmp/a.png", "/tmp/b.jpg", "/tmp/c.gif"],
);

const now = new Date(2026, 10, 29, 17, 30).getTime();
const b = dayBounds(now);
assert.equal(formatDayFast(now, b), "Today");
assert.equal(formatDayFast(now - 86_400_000, b), "Yesterday");
assert.equal(formatDayFast(new Date(2026, 10, 12, 10, 0).getTime(), b), "Nov 12");

const w = windowMessages(Array.from({ length: 120 }, (_, i) => i), 80);
assert.equal(w.visible.length, 80);
assert.equal(w.hiddenCount, 40);
assert.equal(w.visible[0], 40);

// 6. Modifier guard: bare letters (and shift) act, ⌃ / ⌥ / ⌘ chords are left to the keymap.
assert.equal(chordHeld(undefined), false);
assert.equal(chordHeld({ shift: false, control: false, alt: false, platform: false, function: false }), false);
assert.equal(chordHeld({ shift: true, control: false, alt: false, platform: false }), false);
assert.equal(chordHeld({ control: true }), true);
assert.equal(chordHeld({ alt: true }), true);
assert.equal(chordHeld({ platform: true }), true);
assert.equal(chordHeld({ control: true, alt: true }), true);

// 7. Panel focus: watcher started from init() in panel mode only, no render-time claim; onKey guards chords except escape.
const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
assert.doesNotMatch(mainSrc, /claimPanelFocus/);
const ctor = mainSrc.slice(mainSrc.indexOf("  init(p, cx) {"), mainSrc.indexOf("async close()"));
assert.match(ctor, /if \(p\?\.overlay\) cx\.timer\.after\(0, \(\) => this\.listFocus\.focus\(\)\);\n\s*else watchPanelFocus\(this, "chats", cx, \(\) => this\.listFocus\);/);
const renderSrc = mainSrc.slice(mainSrc.indexOf("  render(cx) {"));
assert.doesNotMatch(renderSrc, /PanelFocus\(/);
const onKeySrc = mainSrc.slice(mainSrc.indexOf("  onKey(e, cx, activePeer) {"), mainSrc.indexOf("  setHot("));
assert.match(onKeySrc, /if \(k !== "escape" && chordHeld\(e\.modifiers\)\) return;/);
assert.ok(onKeySrc.indexOf("chordHeld") < onKeySrc.indexOf('k === "a"'));

// 8. watchPanelFocus: takes the keyboard once per fresh request for its slot, only when that slot is in front.
const pfSrc = fs.readFileSync(path.join(__dirname, "panel-focus.js"), "utf8")
  .replace(/^import .*$/m, "")
  .replace(/^export\s+/gm, "");
const harness = { shared: {}, layoutRoot: null };
const pf = new Function("shared", "setShared", "layout",
  `${pfSrc}\nreturn { watchPanelFocus, askPanelFocus, slotInFront };`)(
  (k) => harness.shared[k], (k, v) => { harness.shared[k] = v; }, () => harness.layoutRoot);
const layoutWith = (active, hidden = false) => ({ id: "root", children: [{ id: "panel", hidden, children: [{ id: "panel-body", active }] }] });
let tick = null, every = null, focusCalls = 0, focusedNow = false, notified = 0;
const view = {};
const handle = { focus() { focusCalls++; focusedNow = true; }, is_focused: () => focusedNow };
const fakeCx = { timer: { every(ms, fn) { every = ms; tick = fn; return 1; } }, notify() { notified++; } };
pf.watchPanelFocus(view, "chats", fakeCx, () => handle);
assert.equal(every, 100);
tick(fakeCx); // no request
assert.equal(focusCalls, 0);
harness.layoutRoot = layoutWith("mentions");
pf.askPanelFocus("chats");
tick(fakeCx); // request, but chats not in front yet
assert.equal(focusCalls, 0);
harness.layoutRoot = layoutWith("chats");
tick(fakeCx); // now in front: takes it
assert.equal(focusCalls, 1);
assert.equal(notified, 1);
tick(fakeCx); // same request: only once
assert.equal(focusCalls, 1);
pf.askPanelFocus("mentions");
tick(fakeCx); // another page's request
assert.equal(focusCalls, 1);
pf.askPanelFocus("chats");
harness.layoutRoot = layoutWith("chats", true);
tick(fakeCx); // panel hidden
assert.equal(focusCalls, 1);
harness.layoutRoot = layoutWith("chats");
harness.shared["t3.panelFocus"].at = Date.now() - 2000;
tick(fakeCx); // stale request
assert.equal(focusCalls, 1);

console.log("check-chats: all assertions passed");
