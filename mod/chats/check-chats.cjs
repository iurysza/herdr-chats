const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Load ESM model.js in plain Node CJS (same pattern as herdr-mentions/check-mentions.cjs).
const src = fs.readFileSync(path.join(__dirname, "model.js"), "utf8")
  .replace(/^export\s+(?=(?:async\s+)?function|const|let|var)/gm, "");
const exportsObj = {};
const fn = new Function(
  "exports",
  `${src}\nObject.assign(exports, { addressOfParticipant, pidOfParticipant, normalizeProgram, isExternalBot, botIconFor, probePidFromHcInfo, participantMatchesLive, pairIdFor, parseIndex, parseThread, extractInlineImages, windowMessages, dayBounds, formatDayFast, peersForAgent, chatSummaryForAgent, parseChatLink, formatBytes, harnessGlyph, chordHeld, isRemoteThread, isRemoteThreadId, buildPeer, formatSlugLabel, extractWorkerSlugFromPreview, extractWorktreeName, resolvePeerDisplayName, partitionPeers, peerRelation, projectIdentity, peerSections, flattenPeerSections, liveFingerprint, defaultPeerLanding, SCOPES, SCOPE_TERMINAL, SCOPE_COMPUTER, FILTERS, defaultScope, otherScope, nextFilter, boundaryLabel, remoteRow, localRows, rowMatchesFilter, groupByActor, computerSections, flattenSections, wakeLabel, parseRemoteThread, threadJumpAddress, mentionBlocks, rawEventFile, provenanceRows, BURST_WINDOW_MS, LONG_MSG_CHARS, LONG_MSG_LINES, parseStructuredMessage, parseMessageBlocks, cleanPreview, isSameSenderBurst, annotateMessageBursts, clipLongMessage, formatRelativeTime, programDisplayLabel, transportChipLabel, threadHeaderMeta });`,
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
assert.deepEqual(harnessGlyph("proj"), { text: "P", tone: "accent" });
assert.deepEqual(harnessGlyph("clockwork"), { text: "Cw", tone: "ansi3" });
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
// The watcher's timer is kept in `this.timers` so close() can cancel it.
assert.match(ctor, /if \(p\?\.overlay\) cx\.timer\.after\(0, \(\) => this\.listFocus\.focus\(\)\);\n\s*else this\.timers\.push\(watchPanelFocus\(this, "chats", cx, \(\) => this\.listFocus\)\);/);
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
  assert.equal(get(botProv, "transport").value, "hc");
  assert.equal(get(botProv, "project"), undefined);
  const projProv = U.provenanceRows(
    { id: "m9", from: "t10@100", to: "relaybot", transport: "proj-reply", meta: { project: "demo", taskId: "tsk_1", cardId: "crd_1", channel: "grokbot" } },
    idx.threads["relaybot--t10@100"], idx);
  assert.deepEqual(["transport", "project", "task", "card", "channel", "event"].map((l) => get(projProv, l).value),
    ["proj-reply", "demo", "tsk_1", "crd_1", "grokbot", "proj:m9"]);
  assert.equal(get(U.provenanceRows({ id: "proj:m9", transport: "proj-tell" }, null, idx), "event").value, "proj:m9");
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

// 10. Structured message parser, sender burst grouping, long-message clipping, relative time & header view-model.
{
  const U = exportsObj;

  // Structured agent status/report prefixes.
  const p1 = U.parseStructuredMessage("[talkto-grokbot-fix] needs-iury Agent Infra Lead: Live fix deployed");
  assert.deepEqual(p1, {
    structured: true,
    tag: "talkto-grokbot-fix",
    status: "needs-iury",
    statusTone: "warn",
    senderLabel: "Agent Infra Lead",
    cardId: null,
    body: "Live fix deployed",
  });

  const p2 = U.parseStructuredMessage("[talkto-self-host] done Agent Infra Lead: Self-hosted TalkTo is LIVE");
  assert.equal(p2.structured, true);
  assert.equal(p2.tag, "talkto-self-host");
  assert.equal(p2.status, "done");
  assert.equal(p2.statusTone, "done");
  assert.equal(p2.senderLabel, "Agent Infra Lead");
  assert.equal(p2.body, "Self-hosted TalkTo is LIVE");

  const p3 = U.parseStructuredMessage("[ihp1] blocked Could not read file");
  assert.equal(p3.status, "blocked");
  assert.equal(p3.statusTone, "danger");
  assert.equal(p3.senderLabel, null);
  assert.equal(p3.body, "Could not read file");

  const p4 = U.parseStructuredMessage("[build-9] in_progress Running test suite");
  assert.equal(p4.status, "in progress");
  assert.equal(p4.statusTone, "info");
  assert.equal(p4.body, "Running test suite");

  const p5 = U.parseStructuredMessage("[agent-infra] crd_01MA70R13D82D7ZXYZFV9RT42V (t2ws) Polish complete");
  assert.deepEqual(p5, {
    structured: true,
    tag: "agent-infra",
    status: null,
    statusTone: null,
    senderLabel: "t2ws",
    cardId: "crd_01MA70R13D82D7ZXYZFV9RT42V",
    body: "Polish complete",
  });

  const p6 = U.parseStructuredMessage("[reply agent-infra task:pi-voice-review-fixes status:done] Committed e8d756f");
  assert.equal(p6.structured, true);
  assert.equal(p6.tag, "pi-voice-review-fixes");
  assert.equal(p6.status, "done");
  assert.equal(p6.statusTone, "done");
  assert.equal(p6.body, "Committed e8d756f");

  // An optional origin sits between task and status. It changes nothing shown, and may take the bracket past 96 characters, up to 240.
  const reply = (origin, task = "pi-voice-review-fixes") => `[reply agent-infra task:${task}${origin} status:done] Committed e8d756f`;
  assert.deepEqual(U.parseStructuredMessage(reply(" origin:chief")), p6);
  const longOrigin = reply(` origin:${"o".repeat(64)}`);
  assert.ok(longOrigin.indexOf("]") - 1 > 96);
  assert.deepEqual(U.parseStructuredMessage(longOrigin), p6);
  assert.equal(U.cleanPreview(longOrigin).text, "Committed e8d756f");
  const sized = (n) => reply(" origin:chief", "x".repeat(n - "reply agent-infra task: origin:chief status:done".length));
  assert.equal(sized(240).indexOf("]") - 1, 240);
  assert.equal(U.parseStructuredMessage(sized(240)).status, "done");
  for (const bad of [
    sized(241),
    reply(` origin:${"o".repeat(65)}`), // origin tag too long
    reply(" origin:", "x".repeat(80)), // empty origin
    reply("", "x".repeat(80)), // no origin: the 96 limit still holds
    `[reply agent-infra origin:chief task:${"x".repeat(80)} status:done] body`, // wrong order
    `[from chief task:${"x".repeat(80)} origin:chief status:done] body`, // not a reply
    longOrigin.replace("] ", "]("), // markdown link
  ]) assert.deepEqual([U.parseStructuredMessage(bad).structured, U.parseStructuredMessage(bad).body], [false, bad]);

  const p7 = U.parseStructuredMessage("[from chief task:pi-voice card:crd_01M9ZV] Iury asked for an update");
  assert.equal(p7.structured, true);
  assert.equal(p7.tag, "pi-voice");
  assert.equal(p7.cardId, "crd_01M9ZV");
  assert.equal(p7.body, "Iury asked for an update");

  const fyi = U.parseStructuredMessage("[fyi from chief card:crd_x] heads up");
  assert.deepEqual([fyi.structured, fyi.tag, fyi.cardId, fyi.body], [true, "chief", "crd_x", "heads up"]);
  const crew = U.parseStructuredMessage("[crew reviewer run:crun_1 trigger:schedule project:demo] Read the brief");
  assert.deepEqual([crew.structured, crew.tag, crew.body], [true, "crew reviewer", "Read the brief"]);
  const followUp = U.parseStructuredMessage("[crew follow-up crun_1] Read ctx first");
  assert.deepEqual([followUp.structured, followUp.tag, followUp.body], [true, "crew follow-up", "Read ctx first"]);

  const p8 = U.parseStructuredMessage("[bot task 12] Check logs");
  assert.equal(p8.structured, true);
  assert.equal(p8.tag, "bot task 12");
  assert.equal(p8.status, null);
  assert.equal(p8.body, "Check logs");

  // Prose colon heading words are not misread as sender names.
  const p9 = U.parseStructuredMessage("[deploy] done Note: check metrics");
  assert.equal(p9.senderLabel, null);
  assert.equal(p9.body, "Note: check metrics");

  // Plain conversational messages and markdown links stay completely untouched.
  const plain = U.parseStructuredMessage("Hey Clanker-Zero, hello from clankerpod!");
  assert.equal(plain.structured, false);
  assert.equal(plain.body, "Hey Clanker-Zero, hello from clankerpod!");

  const mdLink = U.parseStructuredMessage("[docs](https://example.com) updated");
  assert.equal(mdLink.structured, false);
  assert.equal(mdLink.body, "[docs](https://example.com) updated");

  // cleanPreview strips structured prefixes for list rows.
  const cp = U.cleanPreview("[talkto-grokbot-fix] needs-iury Agent Infra Lead: Live fix\ndeployed");
  assert.equal(cp.status, "needs-iury");
  assert.equal(cp.statusTone, "warn");
  assert.equal(cp.text, "Live fix deployed");

  // Sender burst grouping within 3-minute window.
  const baseTs = new Date(2026, 11, 19, 10, 0, 0).getTime();
  const bounds = dayBounds(baseTs);
  const burstMsgs = [
    { id: "m1", from: "a", ts: baseTs, outbound: false, wakes: [] },
    { id: "m2", from: "a", ts: baseTs + 60_000, outbound: false, wakes: [] }, // same burst (1m later)
    { id: "m3", from: "a", ts: baseTs + 300_000, outbound: false, wakes: [] }, // new burst (4m after m2)
    { id: "m4", from: "b", ts: baseTs + 310_000, outbound: true, wakes: [] }, // sender changed
    { id: "m5", from: "b", ts: baseTs + 86_400_000, outbound: true, wakes: [] }, // next day
  ];
  const ann = U.annotateMessageBursts(burstMsgs, bounds);
  assert.equal(ann[0].dayBreak, true);
  assert.equal(ann[0].isFirstInBurst, true);
  assert.equal(ann[0].isLastInBurst, false);
  assert.equal(ann[1].sameAsPrev, true);
  assert.equal(ann[1].isFirstInBurst, false);
  assert.equal(ann[1].isLastInBurst, true);
  assert.equal(ann[2].sameAsPrev, false);
  assert.equal(ann[2].isFirstInBurst, true);
  assert.equal(ann[3].sameAsPrev, false);
  assert.equal(ann[4].dayBreak, true);
  assert.equal(ann[4].sameAsPrev, false);

  // Wake receipt on previous message breaks burst so chips breathe cleanly.
  assert.equal(
    U.isSameSenderBurst(
      { from: "a", ts: baseTs, outbound: false, wakes: [{ id: "w1" }] },
      { from: "a", ts: baseTs + 10_000, outbound: false, wakes: [] },
      bounds,
    ),
    false,
  );

  // Long-message clipping (360 chars / 6 lines threshold).
  const shortClip = U.clipLongMessage("Short note");
  assert.equal(shortClip.truncated, false);
  assert.equal(shortClip.preview, "Short note");
  assert.equal(shortClip.totalLines, 1);

  const longLines = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} with content`).join("\n");
  const clippedLines = U.clipLongMessage(longLines);
  assert.equal(clippedLines.truncated, true);
  assert.equal(clippedLines.totalLines, 12);
  assert.equal(clippedLines.hiddenLines, 6);
  assert.ok(clippedLines.preview.endsWith("…"));

  const longChars = "word ".repeat(120).trim();
  const clippedChars = U.clipLongMessage(longChars);
  assert.equal(clippedChars.truncated, true);
  assert.ok(clippedChars.preview.length <= 365);
  assert.ok(clippedChars.hiddenChars > 100);

  // Relative timestamps & transport chips.
  assert.equal(U.formatRelativeTime(baseTs - 20_000, baseTs), "now");
  assert.equal(U.formatRelativeTime(baseTs - 4 * 60_000, baseTs), "4m");
  assert.equal(U.formatRelativeTime(baseTs - 2 * 3_600_000, baseTs), "2h");
  assert.equal(U.formatRelativeTime(baseTs - 86_400_000, baseTs), "Yesterday");
  assert.equal(U.programDisplayLabel("pi"), "Pi");
  assert.equal(U.programDisplayLabel("grokbot"), "Bot");
  assert.equal(U.transportChipLabel({ transport: "talkto" }), "TalkTo");
  assert.equal(U.transportChipLabel({ transport: "grokbot-webhook", external: true }), "Bot");
  assert.equal(U.transportChipLabel({ transport: "hc", peer: { peerProgram: "claude" } }), "Claude");

  // Unified thread header view-model: jump only when target terminal is live right now (never for bots or closed workers).
  const liveTerms = new Map([
    ["t28c", { address: "t28c" }],
    ["t14", { address: "t14" }],
  ]);
  const botHdr = U.threadHeaderMeta({
    mode: "local",
    row: { boundary: "local->ext", external: true },
    me: { name: "Agent Infra Lead", address: "t28c", live: true },
    peer: { peerName: "Grok Bot", peerAddress: "grokbot", external: true, exited: false },
    live: liveTerms,
  });
  assert.equal(botHdr.subtitle, "local→ext · Bot");
  assert.equal(botHdr.readOnly, true);
  assert.equal(botHdr.readOnlyNote, "Read-only · passive capture");
  assert.equal(botHdr.jumpAddress, null);
  assert.equal(botHdr.canPeek, false);

  const closedHdr = U.threadHeaderMeta({
    mode: "peers",
    me: { name: "👑 Agent Infra Lead", address: "t28c", live: true },
    peer: { peerName: "Chat UI Polish", peerAddress: "t2x0", external: false, exited: true },
    live: liveTerms,
  });
  assert.equal(closedHdr.subtitle, "local↔local · Closed");
  assert.equal(closedHdr.readOnly, true);
  assert.equal(closedHdr.readOnlyNote, "Read-only · closed session");
  assert.equal(closedHdr.jumpAddress, null);
  assert.equal(closedHdr.canPeek, false);
  assert.equal(closedHdr.pairTitle.rightAddress, "t2x0");

  const livePeerHdr = U.threadHeaderMeta({
    mode: "peers",
    me: { name: "Lead", address: "t28c", live: true },
    peer: { peerName: "Reviewer", peerAddress: "t14", external: false, exited: false },
    live: liveTerms,
  });
  assert.equal(livePeerHdr.jumpAddress, "t14");
  assert.equal(livePeerHdr.canPeek, true);

  const stalePeerHdr = U.threadHeaderMeta({
    mode: "peers",
    me: { name: "Lead", address: "t28c", live: true },
    peer: { peerName: "Ghost", peerAddress: "t999", external: false, exited: false },
    live: liveTerms,
  });
  assert.equal(stalePeerHdr.jumpAddress, null);
  assert.equal(stalePeerHdr.canPeek, false);

  const chanHdr = U.threadHeaderMeta({
    mode: "remote",
    row: { kind: "channel", title: "#General", memberCount: 4, boundary: "ext->local" },
    thread: { serverName: "podA" },
    jump: { address: "t204", live: true },
  });
  assert.equal(chanHdr.title, "#General");
  assert.equal(chanHdr.subtitle, "podA · 4 seen · ext→local");
  assert.equal(chanHdr.jumpAddress, "t204");
  assert.equal(chanHdr.readOnly, true);

  // Self-contained SVG icon checks for new icons.
  for (const icon of ["info.svg", "terminal.svg", "chevron-up.svg"]) {
    assert.equal(fs.existsSync(path.join(__dirname, "icons", icon)), true);
  }
}

// 11. Historical worker name recovery, active/closed partitioning, This agent scope, and structured message blocks.
{
  const U = exportsObj;

  // Scope label uses "This agent" (never "This terminal").
  assert.deepEqual(U.SCOPES.map((s) => s.label), ["This agent", "My Computer"]);

  // Historical worker threads whose stored name collided with the parent Lead name recover clean worker labels.
  const leadIdx = parseIndex(JSON.stringify({
    version: 1,
    updatedAt: 9000,
    agents: {
      "t28c@66430": { id: "t28c@66430", address: "t28c", fgPid: 66430, name: "👑 Agent Infra Lead", program: "pi", turn: 100 },
      t2x0: { id: "t2x0", address: "t2x0", fgPid: null, name: "👑 Agent Infra Lead", program: "pi", cwd: "/Users/me/dev/personal/tools/agents2", turn: 1 },
      t2wz: { id: "t2wz", address: "t2wz", fgPid: null, name: "👑 Agent Infra Lead", program: "pi", cwd: "/Users/me/dev/worktrees/agents2/agents2-skill-categories", turn: 1 },
      t2wf: { id: "t2wf", address: "t2wf", fgPid: null, name: "👑 Agent Infra Lead", program: "pi", cwd: "/Users/me/dev/worktrees/agents2/coordinated-apply", turn: 1 },
      t2ww: { id: "t2ww", address: "t2ww", fgPid: null, name: "👑 Agent Infra Lead", program: "pi", cwd: "/Users/me/dev/personal/tools/agents2", turn: 1 },
      grokbot: { id: "grokbot", address: "grokbot", fgPid: null, name: "Grok Bot", program: "grokbot" },
    },
    threads: {
      "t28c@66430--t2x0": { id: "t28c@66430--t2x0", a: "t28c@66430", b: "t2x0", count: 1, lastAt: 9000, lastFrom: "t2x0", lastPreview: "[agent-infra] crd_01MA70 (t2x0) [chat-ui-polish] Committed 1d5195a" },
      "t28c@66430--t2wz": { id: "t28c@66430--t2wz", a: "t28c@66430", b: "t2wz", count: 1, lastAt: 8000, lastFrom: "t2wz", lastPreview: "[agent-infra] crd_01MA6Z (t2wz) [agents2-skill-categories] Standardized" },
      "t28c@66430--t2wf": { id: "t28c@66430--t2wf", a: "t28c@66430", b: "t2wf", count: 1, lastAt: 7000, lastFrom: "t28c@66430", lastPreview: "[from Lead t28c] Pushed all repos" },
      "t28c@66430--t2ww": { id: "t28c@66430--t2ww", a: "t28c@66430", b: "t2ww", count: 1, lastAt: 6000, lastFrom: "t2ww", lastPreview: "[agent-infra] crd_01MA6Z (t2ww) Implemented lean worker trim" },
      "grokbot--t28c@66430": { id: "grokbot--t28c@66430", a: "grokbot", b: "t28c@66430", count: 1, lastAt: 5000, lastFrom: "grokbot", lastPreview: "[talkto] done" },
    },
  }));
  const leadLive = new Map([
    ["t28c", { address: "t28c", name: "👑 Agent Infra Lead", title: "👑 Agent Infra Lead", status: "done", isAgent: true, isShell: false, fgPid: 66430, programKey: "pi", turn: 120 }],
  ]);
  const leadPeers = peersForAgent(leadIdx, "t28c", leadLive, {});
  const byAddr = new Map(leadPeers.map((p) => [p.peerAddress, p]));
  assert.equal(byAddr.get("t2x0").peerName, "Chat UI Polish");
  assert.equal(byAddr.get("t2wz").peerName, "Agents2 Skill Categories");
  assert.equal(byAddr.get("t2wf").peerName, "Coordinated Apply");
  assert.equal(byAddr.get("t2ww").peerName, "Worker t2ww");
  assert.equal(byAddr.get("grokbot").peerName, "Grok Bot");
  assert.ok(leadPeers.every((p) => p.peerName !== "👑 Agent Infra Lead"));

  // Active vs Closed partitioning + default landing (never auto-opens Closed workers).
  const part = U.partitionPeers(leadPeers);
  assert.deepEqual(part.active.map((p) => p.peerAddress), ["grokbot"]);
  assert.equal(part.exited.length, 4);
  assert.deepEqual(U.defaultPeerLanding(leadPeers), { showList: true, threadId: null });
  assert.deepEqual(U.defaultPeerLanding([byAddr.get("t2x0")]), { showList: true, threadId: null });
  assert.deepEqual(U.defaultPeerLanding([byAddr.get("grokbot")]), { showList: false, threadId: "grokbot--t28c@66430" });

  // LOCAL PAIRS in My Computer sorts strictly newest-first by lastAt (recent chats never sink below older live pairs).
  const mixIdx = parseIndex(JSON.stringify({
    version: 1,
    updatedAt: 9000,
    agents: {
      "t1@10": { address: "t1", fgPid: 10, name: "Lead", program: "pi" },
      "t2@20": { address: "t2", fgPid: 20, name: "LivePeer", program: "claude" },
      t3: { address: "t3", fgPid: null, name: "ClosedWorker", program: "pi" },
    },
    threads: {
      "t1@10--t2@20": { id: "t1@10--t2@20", a: "t1@10", b: "t2@20", count: 2, lastAt: 5000, lastFrom: "t2@20", lastPreview: "hi" },
      "t1@10--t3": { id: "t1@10--t3", a: "t1@10", b: "t3", count: 1, lastAt: 9000, lastFrom: "t3", lastPreview: "done" },
    },
  }));
  const mixLive = new Map([
    ["t1", { address: "t1", name: "Lead", title: "Lead", status: "idle", isAgent: true, fgPid: 10, programKey: "pi" }],
    ["t2", { address: "t2", name: "LivePeer", title: "LivePeer", status: "working", isAgent: true, fgPid: 20, programKey: "claude" }],
  ]);
  const mixSecs = U.computerSections(mixIdx, mixLive, {}, { now: 10_000 });
  assert.deepEqual(mixSecs.local.map((r) => r.threadId), ["t1@10--t3", "t1@10--t2@20"]);

  // Structured message block parser: headings, unordered bullets, ordered lists, and paragraphs.
  const sampleReport = [
    "Audited all 27 skills in agent-skills.",
    "",
    "Tagged (2 previously missing):",
    "- skills/better-ui/SKILL.md -> visual-media",
    "- skills/implicit-state-machines/SKILL.md -> development",
    "",
    "Moved: none (no personal-apps skills exist).",
    "",
    "Verification:",
    "1. check.sh passed",
    "2. frontmatter valid",
  ].join("\n");
  const parsedBlocks = U.parseMessageBlocks(sampleReport);
  assert.deepEqual(parsedBlocks, [
    { kind: "paragraph", text: "Audited all 27 skills in agent-skills." },
    { kind: "heading", text: "Tagged (2 previously missing):" },
    { kind: "bullets", items: ["skills/better-ui/SKILL.md -> visual-media", "skills/implicit-state-machines/SKILL.md -> development"] },
    { kind: "paragraph", text: "Moved: none (no personal-apps skills exist)." },
    { kind: "heading", text: "Verification:" },
    { kind: "ordered", items: [{ num: "1", text: "check.sh passed" }, { num: "2", text: "frontmatter valid" }] },
  ]);

  // UI invariants: no "This terminal", no "Exited"/"EXITED" user strings, no unread/status dots or statusChip in UI files.
  const uniSrc = fs.readFileSync(path.join(__dirname, "unified.js"), "utf8");
  for (const uiFile of [mainSrc, uniSrc]) {
    assert.doesNotMatch(uiFile, /"This terminal"|"THIS TERMINAL"/);
    assert.doesNotMatch(uiFile, /"Exited"|"EXITED"|"exited"/);
    assert.doesNotMatch(uiFile, /statusChip|statusColor/);
  }
}

// 12. This agent list: this project's workers apart from other projects, bots and Chief.
{
  const U = exportsObj;
  const term = (address, parent, project, role) => ({
    address, title: address, status: "idle", isAgent: true, isShell: false, programKey: "pi",
    ...U.projectIdentity({ parent, labels: { ...(project && { project }), ...(role && { "project.role": role }) } }),
  });
  const terms = [
    term("lead", null, "infra", "lead"),
    term("w1", "lead", "infra", "worker"),
    term("w2", "oldlead", "infra", "worker"), // its Lead was replaced: the project still places it
    term("crew", null, "infra", "reviewer"),
    term("sub", "lead", null, null), // spawned by hand, no project labels
    term("lead2", null, "blog", "lead"),
    term("w3", "lead2", "blog", "worker"),
    term("chief", null, null, "chief"),
    term("loose", null, null, null),
    { ...term("gone", "lead", "infra", "worker"), isAgent: false, isShell: true }, // exited, metadata still there
    term("reused", "lead", "infra", "worker"), // another program now runs under a closed peer's address
  ];
  const live = new Map(terms.map((x) => [x.address, x]));
  const by = (a, b) => U.peerRelation(live.get(a), live.get(b));

  assert.deepEqual(U.projectIdentity({}), { parent: null, project: null, role: null });
  assert.deepEqual(U.projectIdentity(null), { parent: null, project: null, role: null });
  for (const w of ["w1", "w2", "crew", "sub"]) assert.equal(by("lead", w), "worker", w);
  for (const o of ["lead2", "w3", "chief", "loose"]) assert.equal(by("lead", o), "other", o);
  assert.equal(by("w1", "lead"), "project");
  assert.equal(by("w1", "w2"), "worker");
  assert.equal(by("sub", "lead"), "project");
  assert.equal(by("chief", "loose"), "other"); // two missing projects are not the same project
  assert.equal(U.peerRelation(null, live.get("w1")), "other");
  assert.equal(U.peerRelation(live.get("lead"), undefined), "other");

  const indexFor = (me, addrs) => parseIndex(JSON.stringify({
    version: 1,
    agents: Object.fromEntries([me, ...addrs].map((a) => [a, { address: a, name: a, program: a === "grokbot" ? "grokbot" : a === "reused" ? "codex" : "pi" }])),
    threads: Object.fromEntries(addrs.map((a, i) => [`${me}--${a}`, { id: `${me}--${a}`, a: me, b: a, count: 1, lastAt: 1000 - i, lastFrom: a }])),
  }));
  const sectionsFor = (me, addrs, map = live) => U.peerSections(peersForAgent(indexFor(me, addrs), me, map, {}), map.get(me));
  const shape = (secs) => secs.map((s) => [s.label, s.peers.map((p) => p.peerAddress)]);

  // Newest first within a section; a closed worker is Closed even while its terminal still carries project labels.
  const mixed = sectionsFor("lead", ["lead2", "w1", "gone", "grokbot", "reused", "w2", "chief", "missing"]);
  assert.deepEqual(shape(mixed), [
    ["WORKERS", ["w1", "w2"]],
    ["OTHER PROJECTS", ["lead2", "grokbot", "chief"]],
    ["CLOSED", ["gone", "reused", "missing"]],
  ]);

  // Empty sections are left out.
  assert.deepEqual(shape(sectionsFor("lead", ["w1"])), [["WORKERS", ["w1"]]]);
  assert.deepEqual(shape(sectionsFor("lead", ["lead2"])), [["OTHER PROJECTS", ["lead2"]]]);
  assert.deepEqual(shape(sectionsFor("lead", ["gone"])), [["CLOSED", ["gone"]]]);
  assert.deepEqual(U.peerSections([]), []);
  // From a worker, its Lead is not a worker and not another project.
  assert.deepEqual(shape(sectionsFor("w1", ["lead", "w2", "w3"])), [["THIS PROJECT", ["lead", "w2"]], ["OTHER PROJECTS", ["w3"]]]);
  // No project of its own and no workers: one plain list that does not fold.
  const plain = sectionsFor("loose", ["lead", "chief"]);
  assert.deepEqual(shape(plain), [["ACTIVE", ["lead", "chief"]]]);
  assert.equal(U.flattenPeerSections(plain, new Set(["active"])).length, 2);

  // j/k walk what is drawn: across sections, past folded ones.
  const walk = (folded) => U.flattenPeerSections(mixed, new Set(folded)).map((p) => p.peerAddress);
  assert.deepEqual(walk(["closed"]), ["w1", "w2", "lead2", "grokbot", "chief"]);
  assert.deepEqual(walk(["mine", "closed"]), ["lead2", "grokbot", "chief"]);
  assert.deepEqual(walk(["others"]), ["w1", "w2", "gone", "reused", "missing"]);
  assert.deepEqual(walk(["mine", "others", "closed"]), []);
  assert.equal(walk([]).length, 8);

  // The view's own cursor code, run against a stub.
  const method = (name, args) => {
    const from = mainSrc.indexOf(`\n  ${name}(${args}) {`);
    assert.ok(from >= 0, name);
    const body = mainSrc.slice(mainSrc.indexOf("{", from) + 1, mainSrc.indexOf("\n  }\n", from));
    return new Function("flattenPeerSections", "peerSections", "SCOPE_COMPUTER", `return function (${args}) {${body}\n}`)(U.flattenPeerSections, U.peerSections, U.SCOPE_COMPUTER);
  };
  const cx = { notify() {} };
  const opened = [];
  const stub = {
    lastAgent: "lead",
    foldedPeers: new Set(["closed"]),
    peerCursorId: "lead--w2",
    peerRowIndex: new Map(),
    selectedThreadId: "lead--w2",
    currentScope: () => U.SCOPE_TERMINAL,
    currentPeers: () => mixed.flatMap((s) => s.peers),
    liveSnapshot: () => ({ live }),
    selectThread(id) { opened.push(id); this.selectedThreadId = id; },
    peerSections: method("peerSections", "peers"),
    visiblePeers: method("visiblePeers", "peers"),
    movePeerCursor: method("movePeerCursor", "delta, cx"),
    togglePeerSection: method("togglePeerSection", "id, cx"),
    stepPeer: method("stepPeer", "delta, cx"),
  };
  stub.movePeerCursor(1, cx);
  assert.equal(stub.peerCursorId, "lead--lead2");
  stub.movePeerCursor(-1, cx);
  assert.equal(stub.peerCursorId, "lead--w2");
  stub.togglePeerSection("others", cx);
  stub.movePeerCursor(1, cx);
  assert.equal(stub.peerCursorId, "lead--w2"); // everything below is folded
  stub.togglePeerSection("closed", cx);
  stub.movePeerCursor(1, cx);
  assert.equal(stub.peerCursorId, "lead--gone");
  stub.stepPeer(1, cx); // next thread follows the list's order, into a folded section
  stub.stepPeer(-1, cx);
  assert.deepEqual(opened, ["lead--lead2", "lead--w2"]);

  // A change in what places a peer invalidates the cached peers.
  const print = (over) => U.liveFingerprint(new Map([["w1", { ...live.get("w1"), ...over }]]));
  for (const over of [{ parent: "x" }, { project: "x" }, { role: "lead" }]) assert.notEqual(print(over), print({}));

  // My Computer keeps its own sections and filters.
  const comp = U.computerSections(indexFor("lead", ["w1", "lead2"]), live, {}, { filter: "local", focusAddress: "lead" });
  assert.deepEqual(comp.local.map((r) => r.peer.peerAddress), ["w1", "lead2"]);
}

console.log("check-chats: all assertions passed");
