const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

(async () => {
  const U = await import("./model.js");
  const { dayBounds, parseIndex, peersForAgent } = U;
  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");

  // 10. Structured message parser, sender burst grouping, long-message clipping, relative time & header view-model.
  {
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

    // Relative timestamps.
    assert.equal(U.formatRelativeTime(baseTs - 20_000, baseTs), "now");
    assert.equal(U.formatRelativeTime(baseTs - 4 * 60_000, baseTs), "4m");
    assert.equal(U.formatRelativeTime(baseTs - 2 * 3_600_000, baseTs), "2h");
    assert.equal(U.formatRelativeTime(baseTs - 86_400_000, baseTs), "Yesterday");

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

    assert.equal(botHdr.jumpAddress, null);
    assert.equal(botHdr.canPeek, false);

    const closedHdr = U.threadHeaderMeta({
      mode: "peers",
      me: { name: "👑 Agent Infra Lead", address: "t28c", live: true },
      peer: { peerName: "Chat UI Polish", peerAddress: "t2x0", external: false, exited: true },
      live: liveTerms,
    });

    assert.equal(closedHdr.jumpAddress, null);
    assert.equal(closedHdr.canPeek, false);
    assert.equal(closedHdr.title, "Chat UI Polish"); // beside its agent, only the other side is named
    assert.equal(botHdr.title, "Grok Bot");
    assert.equal(U.threadHeaderMeta({ mode: "local", me: { name: "Lead" }, peer: { peerName: "Reviewer", peerAddress: "t14" } }).title, "Lead ↔ Reviewer");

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
    assert.equal(chanHdr.jumpAddress, "t204");

    // Self-contained SVG icon checks for new icons.
    for (const icon of ["info.svg", "terminal.svg"]) {
      assert.equal(fs.existsSync(path.join(__dirname, "icons", icon)), true);
    }
  }

  // 11. Historical worker name recovery, active/closed partitioning, This agent scope, and structured message blocks.
  {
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
    const uiFiles = fs.readdirSync(__dirname).filter((f) => /^(?:main|unified).*\.js$/.test(f));

    for (const f of uiFiles) {
      const uiFile = fs.readFileSync(path.join(__dirname, f), "utf8");
      assert.doesNotMatch(uiFile, /"This terminal"|"THIS TERMINAL"/, f);
      assert.doesNotMatch(uiFile, /"Exited"|"EXITED"|"exited"/, f);
      assert.doesNotMatch(uiFile, /statusChip|statusColor/, f);
    }
  }

  // 12. This agent list: this project's workers apart from other projects, bots and Chief.
  {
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
      ["Workers", ["w1", "w2"]],
      ["Other projects", ["lead2", "grokbot", "chief"]],
      ["Closed", ["gone", "reused", "missing"]],
    ]);

    // Empty sections are left out.
    assert.deepEqual(shape(sectionsFor("lead", ["w1"])), [["Workers", ["w1"]]]);
    assert.deepEqual(shape(sectionsFor("lead", ["lead2"])), [["Other projects", ["lead2"]]]);
    assert.deepEqual(shape(sectionsFor("lead", ["gone"])), [["Closed", ["gone"]]]);
    assert.deepEqual(U.peerSections([]), []);
    // From a worker, its Lead is not a worker and not another project.
    assert.deepEqual(shape(sectionsFor("w1", ["lead", "w2", "w3"])), [["This project", ["lead", "w2"]], ["Other projects", ["w3"]]]);
    // No project of its own and no workers: one plain list that does not fold.
    const plain = sectionsFor("loose", ["lead", "chief"]);
    assert.deepEqual(shape(plain), [["Active", ["lead", "chief"]]]);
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

    // My Computer keeps its own sections.
    const comp = U.computerSections(indexFor("lead", ["w1", "lead2"]), live, {}, { focusAddress: "lead" });
    assert.deepEqual(comp.local.map((r) => r.peer.peerAddress), ["w1", "lead2"]);
  }

  console.log("check-chats-messages: all assertions passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
