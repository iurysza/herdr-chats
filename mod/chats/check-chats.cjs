const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Load ESM model.js in plain Node CJS (same pattern as herdr-mentions/check-mentions.cjs).
const src = fs.readFileSync(path.join(__dirname, "model.js"), "utf8")
  .replace(/^export\s+(?=(?:async\s+)?function|const|let|var)/gm, "");
const exportsObj = {};
const fn = new Function(
  "exports",
  `${src}\nObject.assign(exports, { addressOfParticipant, pidOfParticipant, normalizeProgram, isExternalBot, botIconFor, probePidFromHcInfo, participantMatchesLive, pairIdFor, parseIndex, parseThread, extractInlineImages, windowMessages, dayBounds, formatDayFast, peersForAgent, chatSummaryForAgent, parseChatLink, formatBytes, harnessGlyph, chordHeld, isRemoteThread, isRemoteThreadId, buildPeer, SCOPE_TERMINAL, SCOPE_COMPUTER, FILTERS, defaultScope, otherScope, nextFilter, boundaryLabel, remoteRow, localRows, rowMatchesFilter, groupByActor, computerSections, flattenSections, wakeLabel, parseRemoteThread, threadJumpAddress, mentionBlocks, rawEventFile, provenanceRows });`,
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
const onKeySrc = mainSrc.slice(mainSrc.indexOf("  onKey(e, cx, activePeer, ui) {"), mainSrc.indexOf("  setHot("));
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

// 9. Unified view. Fixture names and IDs are arbitrary: nothing in model.js knows any of them.
{
  const U = exportsObj;
  const now = 2_000_000_000_000;
  const SRV = "5f0c1a2b-0000-4000-8000-00000000abcd";
  const idx = parseIndex(JSON.stringify({
    version: 1,
    updatedAt: now,
    agents: {
      "t10@100": { address: "t10", fgPid: 100, name: "Alpha", program: "pi" },
      "t11@110": { address: "t11", fgPid: 110, name: "Beta", program: "codex" },
      "t12@120": { address: "t12", fgPid: 120, name: "Gone", program: "pi" },
      "t13@130": { address: "t13", fgPid: 130, name: "AlsoGone", program: "pi" },
      relaybot: { address: "relaybot", name: "RelayBot", program: "grokbot" },
    },
    threads: {
      "t10@100--t11@110": { id: "t10@100--t11@110", a: "t10@100", b: "t11@110", count: 3, lastAt: now - 60_000, lastFrom: "t11@110", lastPreview: "done" },
      "t12@120--t13@130": { id: "t12@120--t13@130", a: "t12@120", b: "t13@130", count: 9, lastAt: now - 30_000, lastFrom: "t12@120", lastPreview: "old" },
      "relaybot--t10@100": { id: "relaybot--t10@100", a: "relaybot", b: "t10@100", count: 2, lastAt: now - 20_000, lastFrom: "relaybot", lastPreview: "task 7" },
      "tt-5f0c1a2b-ch-c1": {
        id: "tt-5f0c1a2b-ch-c1", type: "channel", transport: "talkto", serverId: SRV, serverName: "podA", conversationId: "c1", conversationName: "#lobby",
        members: [{ id: "p1", name: "Quill", agentType: "hermes" }, { id: "p2", name: "Onyx", agentType: "grok" }],
        count: 4, lastAt: now - 10_000, boundary: "ext->local", lastFromName: "Quill", lastPreview: "hello all", selfId: "p9", selfName: "Local-One",
        lastWake: { at: now - 9_000, of: "tt:5f0c1a2b:m4", by: "t10@100", byName: "Alpha", address: "t10" },
      },
      "tt-5f0c1a2b-dm-c2": {
        id: "tt-5f0c1a2b-dm-c2", type: "dm", transport: "talkto", serverId: SRV, serverName: "podA", conversationId: "c2",
        members: [{ id: "p1", name: "Quill", agentType: "hermes" }], count: 2, lastAt: now - 5_000, boundary: "local->ext",
        lastPreview: "on it", peerId: "p1", peerName: "Quill", peerAgentType: "hermes", selfId: "p9", selfName: "Local-One",
        lastVia: { at: now - 5_000, address: "t11", name: "Beta" },
      },
    },
  }));
  const live = new Map([
    ["t10", { address: "t10", name: "Alpha", title: "Alpha", status: "idle", isAgent: true, fgPid: 100, programKey: "pi" }],
    ["t11", { address: "t11", name: "Beta", title: "Beta", status: "working", isAgent: true, fgPid: 110, programKey: "codex" }],
  ]);

  // Remote threads are indexed apart and never show up as 1:1 peers.
  assert.equal(idx.remoteThreads.length, 2);
  assert.deepEqual(idx.channels.map((t) => t.conversationName), ["#lobby"]);
  assert.deepEqual(idx.dms.map((t) => t.peerName), ["Quill"]);
  assert.equal(U.isRemoteThread(idx.threads["tt-5f0c1a2b-dm-c2"]), true);
  assert.equal(U.isRemoteThread(idx.threads["t10@100--t11@110"]), false);
  assert.equal(U.isRemoteThreadId("tt-5f0c1a2b-ch-c1"), true);
  assert.equal(U.isRemoteThreadId("t28c@pid--t2wr"), false);
  assert.equal(U.isRemoteThreadId("grokbot--t1tr"), false);
  assert.deepEqual(peersForAgent(idx, "t10", live, {}).map((p) => p.threadId).sort(), ["relaybot--t10@100", "t10@100--t11@110"]);
  assert.ok(peersForAgent(idx, "t11", live, {}).every((p) => !p.threadId.startsWith("tt-")));

  // Scope and filter cycling.
  assert.equal(U.defaultScope(true, 2), U.SCOPE_TERMINAL);
  assert.equal(U.defaultScope(true, 0), U.SCOPE_COMPUTER);
  assert.equal(U.defaultScope(false, 3), U.SCOPE_COMPUTER);
  assert.equal(U.otherScope(U.SCOPE_COMPUTER), U.SCOPE_TERMINAL);
  assert.deepEqual(U.FILTERS.map((f) => f.label), ["All", "External", "Local", "Woke me"]);
  assert.equal(U.nextFilter("all"), "external");
  assert.equal(U.nextFilter("woke"), "all");
  assert.equal(U.nextFilter("all", -1), "woke");
  assert.equal(U.boundaryLabel("ext->local"), "ext→local");
  assert.equal(U.boundaryLabel("local<->local"), "local↔local");

  // Sections: channels, remote grouped by actor (TalkTo DM and bot thread alike), local only while live.
  const all = U.computerSections(idx, live, {}, { now });
  assert.deepEqual(all.channels.map((r) => r.title), ["#lobby"]);
  assert.equal(all.channels[0].preview, "Quill: hello all");
  assert.equal(all.channels[0].wake.address, "t10");
  assert.deepEqual(all.remote.map((g) => g.name), ["Quill", "RelayBot"]);
  assert.equal(all.remote[0].rows[0].via, "t11");
  assert.equal(all.remote[0].rows[0].unread, false); // the last message left this Mac
  assert.equal(all.remote[1].rows[0].transport, "grokbot-webhook");
  assert.equal(all.remote[1].rows[0].boundary, "ext->local");
  assert.deepEqual(all.local.map((r) => r.threadId), ["t10@100--t11@110"]); // both sides of the other pair exited
  assert.equal(all.local[0].title, "Alpha ↔ Beta");
  assert.deepEqual(all.counts, { all: 4, external: 3, local: 1, woke: 1 });
  assert.equal(U.computerSections(idx, live, {}, { now, focusAddress: "t11" }).local[0].title, "Beta ↔ Alpha");
  assert.deepEqual(U.flattenSections(all, false).map((r) => r.kind), ["channel", "dm", "local"].slice(0, 2).concat(["local"]));
  assert.equal(U.flattenSections(all, false).length, 3); // LOCAL closed: only the bot thread counted as remote
  assert.equal(U.flattenSections(all, true).length, 4);
  const woke = U.computerSections(idx, live, {}, { now, filter: "woke" });
  assert.equal(U.flattenSections(woke, true).length, 1);
  const onlyLocal = U.computerSections(idx, live, {}, { now, filter: "local" });
  assert.equal(U.flattenSections(onlyLocal, false).length, 1); // the Local filter opens LOCAL
  assert.equal(U.computerSections(idx, live, { "tt-5f0c1a2b-ch-c1": now }, { now }).channels[0].unread, false);
  assert.equal(all.channels[0].unread, true);

  // Remote transcript: receipts attach to their message, a held summary yields to the full text.
  const line = (o) => JSON.stringify(o);
  const raw = [
    line({ id: "tt-held:5f0c1a2b:m1", ts: 1000, observedAt: 1000, kind: "message", boundary: "ext->local", fromName: "Quill", text: "first li", messageId: "m1", partial: true }),
    line({ id: "tt:5f0c1a2b:m1", ts: 900, observedAt: 2000, kind: "message", boundary: "ext->local", from: "p1", fromName: "Quill", fromAgentType: "hermes", text: "first line in full @Local-One.", messageId: "m1", sequence: 7, serverId: SRV, conversationId: "c2" }),
    line({ id: "tt-wake:5f0c1a2b:m1:t10@100", ts: 2000, observedAt: 2000, kind: "wake", receipt: { of: "tt:5f0c1a2b:m1", by: "t10@100", byName: "Alpha", result: "delivered" }, local: { address: "t10", name: "Alpha" } }),
    line({ id: "tt-wake:5f0c1a2b:m1:t10@100", ts: 2000, observedAt: 2000, kind: "wake", receipt: { of: "tt:5f0c1a2b:m1", by: "t10@100", byName: "Alpha" }, local: { address: "t10" } }),
    line({ id: "tt:5f0c1a2b:m2", ts: 3000, observedAt: 3000, kind: "message", boundary: "local->ext", from: "p9", fromName: "Local-One", to: "p1", text: "on it", messageId: "m2", sequence: 8, local: { address: "t11", name: "Beta" } }),
    line({ id: "tt-confirm:5f0c1a2b:m1:p9", ts: 3500, kind: "confirm", receipt: { of: "tt:5f0c1a2b:m1", by: "p9", byName: "Local-One" } }),
    "not json",
  ].join("\n");
  const msgs = U.parseRemoteThread(raw);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].text, "first line in full @Local-One.");
  assert.equal(msgs[0].partial, undefined);
  assert.equal(msgs[0].wakes.length, 1);
  assert.equal(msgs[0].wakes[0].label, "woke t10 · Alpha");
  assert.equal(msgs[0].confirms[0].name, "Local-One");
  assert.equal(msgs[1].outbound, true);
  assert.deepEqual(msgs[1].via, { address: "t11", name: "Beta" });
  assert.equal(U.threadJumpAddress(idx.threads["tt-5f0c1a2b-dm-c2"], msgs), "t11");
  assert.equal(U.threadJumpAddress(idx.threads["tt-5f0c1a2b-ch-c1"], []), "t10");
  assert.deepEqual(U.parseRemoteThread(""), []);
  assert.equal(U.wakeLabel({ address: "t10", name: "t10" }), "woke t10");

  // Mentions: only lines holding one are split; trailing punctuation stays glued; self is marked.
  const blocks = U.mentionBlocks("plain line\nhey @Local-One, see @Quill.\nlast", ["Local-One"]);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].parts, null);
  const mentions = blocks[1].parts.filter((p) => p.mention);
  assert.deepEqual(mentions.map((p) => [p.text, p.self]), [["@Local-One", true], ["@Quill", false]]);
  assert.ok(blocks[1].parts.some((p) => p.glue && p.text === ","));
  assert.deepEqual(U.mentionBlocks("no mention here"), [{ text: "no mention here", parts: null }]);
  assert.equal(U.mentionBlocks("mail a@b.c").length, 1);

  // Provenance.
  const prov = U.provenanceRows(msgs[0], idx.threads["tt-5f0c1a2b-dm-c2"], idx);
  const get = (rows, label) => rows.find((r) => r.label === label);
  assert.equal(get(prov, "transport").value, "talkto");
  assert.equal(get(prov, "boundary").value, "ext→local");
  assert.equal(get(prov, "server").value, `podA · ${SRV}`);
  assert.equal(get(prov, "sequence").value, "7");
  assert.equal(get(prov, "woke terminal").terminal, "t10");
  assert.equal(get(prov, "confirmed by").value, "Local-One");
  assert.equal(get(prov, "event").value, "tt:5f0c1a2b:m1");
  assert.equal(get(U.provenanceRows(msgs[1], idx.threads["tt-5f0c1a2b-dm-c2"], idx), "via terminal").terminal, "t11");
  const localProv = U.provenanceRows({ id: "abc", from: "t10@100", to: "t11@110", fromName: "Alpha", fromAddress: "t10", toAddress: "t11", kind: "message" }, idx.threads["t10@100--t11@110"], idx);
  assert.equal(get(localProv, "transport").value, "hc");
  assert.equal(get(localProv, "boundary").value, "local↔local");
  assert.equal(get(localProv, "event").value, "hc:abc");
  const botProv = U.provenanceRows({ id: "x", from: "relaybot", to: "t10@100", kind: "message" }, idx.threads["relaybot--t10@100"], idx);
  assert.equal(get(botProv, "boundary").value, "ext→local");
  assert.equal(U.rawEventFile("/s", { observedAt: Date.UTC(2026, 0, 2, 23, 59) }), "/s/events/2026-01-02.jsonl");
  assert.equal(U.rawEventFile("/s", {}), null);

  // The view keeps its rules in model.js and its remote drawing in unified.js.
  const uniSrc = fs.readFileSync(path.join(__dirname, "unified.js"), "utf8");
  assert.doesNotMatch(uniSrc, /gradient/i);
  assert.doesNotMatch(uniSrc, /from "herdr"/);
  for (const src of [uniSrc, mainSrc, fs.readFileSync(path.join(__dirname, "model.js"), "utf8")]) {
    assert.doesNotMatch(src, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i); // no baked-in server or participant ID
  }
}

console.log("check-chats: all assertions passed");
