// Peer display-name resolution, project relations, peer sections, and "This agent" peer lists.

import {
  addressOfParticipant,
  isExternalBot,
  isHumanParticipant,
  isRemoteThread,
  participantMatchesLive,
} from "./model-core.js";

const SLUG_ACRONYMS = new Map([
  ["ui", "UI"],
  ["ux", "UX"],
  ["api", "API"],
  ["cli", "CLI"],
  ["id", "ID"],
  ["pr", "PR"],
  ["db", "DB"],
  ["mcp", "MCP"],
  ["qa", "QA"],
  ["oom", "OOM"],
  ["hc", "hc"],
  ["pi", "Pi"],
  ["ios", "iOS"],
  ["macos", "macOS"],
  ["ssh", "SSH"],
  ["url", "URL"],
  ["json", "JSON"],
  ["css", "CSS"],
  ["html", "HTML"],
  ["svg", "SVG"],
  ["sdk", "SDK"],
  ["ci", "CI"],
]);

/** Format a lowercase kebab/snake slug (`chat-ui-polish` -> `Chat UI Polish`) while leaving mixed-case names intact. */
export function formatSlugLabel(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";

  if (!s) return "";

  if (/\s/.test(s) || /[A-Z]/.test(s)) return s;
  const parts = s.split(/[-_]+/).filter(Boolean);

  if (parts.length <= 1) return SLUG_ACRONYMS.get(s.toLowerCase()) || (s[0].toUpperCase() + s.slice(1));

  return parts
    .map((w) => SLUG_ACRONYMS.get(w.toLowerCase()) || (w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

function normalizeNameForCompare(name) {
  return String(name || "")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isRealSlug(raw) {
  const s = String(raw || "").trim();

  if (!s || s.length > 48 || /\s/.test(s)) return false;

  if (/^(?:crd|tsk|msg)_/i.test(s) || /^\d+$/.test(s)) return false;

  return /^[a-z0-9][a-z0-9._-]*$/i.test(s) && /[a-z]/i.test(s);
}

/** Extract a worker task slug from a preview like `[agent-infra] crd_... (t2x0) [chat-ui-polish] ...` or `[integrate-links] Done...`. */
export function extractWorkerSlugFromPreview(preview) {
  const s = typeof preview === "string" ? preview.trim() : "";

  if (!s) return null;
  // Pattern 1: proj report header with explicit worker tag `[project] crd_... (addr) [worker-slug] ...`
  const afterAddr = /^\[[^\]\n]{1,48}\]\s+(?:crd_[A-Za-z0-9_-]+\s+)?\([a-z0-9][a-z0-9._-]{1,24}\)\s+\[([^\]\n]{1,48})\]/i.exec(s);

  if (afterAddr && isRealSlug(afterAddr[1])) return afterAddr[1].trim();

  // Pattern 2: proj report header WITHOUT worker tag (`[agent-infra] crd_... (t2ww) body`): do not treat project ID as worker name.
  if (/^\[[^\]\n]{1,48}\]\s+(?:crd_[A-Za-z0-9_-]+\s+)?\([a-z0-9][a-z0-9._-]{1,24}\)/i.test(s)) return null;
  // Pattern 3: leading `[worker-slug] body` (ignoring `[from ...]`, `[reply ...]`, `[bot task ...]`).
  const lead = /^\[([^\]\n]{1,48})\]\s+/.exec(s);

  if (lead && isRealSlug(lead[1])) return lead[1].trim();

  return null;
}

/** Extract the worktree branch folder name from a path like `.../dev/worktrees/<repo>/<name>`. */
export function extractWorktreeName(pathStr) {
  const s = typeof pathStr === "string" ? pathStr.trim() : "";

  if (!s) return null;
  const m = /\/worktrees\/[^/]+\/([^/]+)(?:\/|$)/.exec(s);

  if (!m || !m[1] || /^\d+$/.test(m[1])) return null;

  return m[1].trim();
}

export function liveTerminalDisplayName(liveTerm) {
  if (!liveTerm || typeof liveTerm !== "object") return null;

  const projTitle =
    (typeof liveTerm.projTitle === "string" && liveTerm.projTitle.trim()) ||
    (typeof liveTerm.labels?.["proj.title"] === "string" && liveTerm.labels["proj.title"].trim()) ||
    (typeof liveTerm.labels?.["project.title"] === "string" && liveTerm.labels["project.title"].trim()) ||
    "";

  if (projTitle) return projTitle;
  const isSubagent = Boolean(liveTerm.isSubagent || liveTerm.parent || liveTerm.labels?.parent || liveTerm.labels?.["project.role"] === "worker");
  const rawName = typeof liveTerm.rawName === "string" ? liveTerm.rawName.trim() : (typeof liveTerm.name === "string" ? liveTerm.name.trim() : "");

  if (isSubagent && rawName && !/^\d+$/.test(rawName) && rawName !== liveTerm.address) {
    return formatSlugLabel(rawName);
  }

  return liveTerm.title || liveTerm.name || null;
}

/**
 * Resolve a peer's display name, recovering clean worker labels for historical threads whose stored
 * `name` inherited the parent Lead's tab title (`peerName === meName`).
 */
export function resolvePeerDisplayName({ peerAddr, storedPeer, livePeer, peerAlive, myAddr, myName, lastPreview }) {
  const initial = peerAlive
    ? (liveTerminalDisplayName(livePeer) || storedPeer?.name || peerAddr)
    : (storedPeer?.name || peerAddr);

  const normInitial = normalizeNameForCompare(initial);
  const normMe = normalizeNameForCompare(myName);
  const collides = Boolean(peerAddr && peerAddr !== myAddr && normMe && normInitial && normInitial === normMe);

  if (!collides) return initial;

  // (a) Live terminal metadata if available and non-colliding.
  const liveCandidate = liveTerminalDisplayName(livePeer);

  if (liveCandidate && normalizeNameForCompare(liveCandidate) !== normMe && liveCandidate !== peerAddr) {
    return liveCandidate;
  }

  // (b) Explicit `[slug]` tag in the thread's preview.
  const slug = extractWorkerSlugFromPreview(lastPreview);

  if (slug) return formatSlugLabel(slug);

  // (c) Worktree folder basename from stored cwd or session path.
  const wt = extractWorktreeName(storedPeer?.cwd) || extractWorktreeName(storedPeer?.sessionId);

  if (wt) return formatSlugLabel(wt);

  // (d) Guaranteed distinct worker fallback.
  return `Worker ${peerAddr}`;
}

export const RELATION_WORKER = "worker";
export const RELATION_PROJECT = "project";
export const RELATION_OTHER = "other";

/** The metadata `peerRelation` reads, from a terminal as Herdr describes it. */
export function projectIdentity(term) {
  const label = (key) => (typeof term?.labels?.[key] === "string" && term.labels[key].trim()) || null;

  return {
    parent: (typeof term?.parent === "string" && term.parent.trim()) || null,
    project: label("project"),
    role: label("project.role")?.toLowerCase() || null,
  };
}

/**
 * How a live peer relates to the focused agent: a `worker` it spawned or that serves its project, someone else
 * in its `project` (its own Lead), or `other` (another project, Chief, a bot, or a terminal that names no project).
 * Reads live metadata only, never names or paths.
 */
export function peerRelation(liveMe, livePeer) {
  if (!liveMe || !livePeer) return RELATION_OTHER;

  if (livePeer.parent && livePeer.parent === liveMe.address) return RELATION_WORKER;

  if (liveMe.parent && liveMe.parent === livePeer.address) return RELATION_PROJECT;

  if (!liveMe.project || liveMe.project !== livePeer.project) return RELATION_OTHER;

  return livePeer.role === "lead" || livePeer.role === "chief" ? RELATION_PROJECT : RELATION_WORKER;
}

/** One 1:1 thread seen from one side (`isA`): who the peer is, whether it is still live, and unread state. */
export function buildPeer(index, thread, isA, liveMap = new Map(), seenMap = {}) {
  const aAddr = thread.aAddress || addressOfParticipant(thread.a);
  const bAddr = thread.bAddress || addressOfParticipant(thread.b);
  const myId = isA ? thread.a : thread.b;
  const myAddr = isA ? aAddr : bAddr;
  const peerId = isA ? thread.b : thread.a;
  const peerAddr = isA ? bAddr : aAddr;
  const storedMe = index.agents?.[myId] || null;
  const liveMe = liveMap.get(myAddr) || null;
  const livePeer = liveMap.get(peerAddr) || null;
  const storedPeer = index.agents?.[peerId] || null;
  const external = isExternalBot(storedPeer);
  const peerAlive = !external && Boolean(livePeer) && participantMatchesLive(peerId, storedPeer, livePeer);
  const status = external ? "external" : peerAlive ? (livePeer.status || "idle") : "exited";
  const myName = liveTerminalDisplayName(liveMe) || storedMe?.name || null;

  const name = external
    ? (storedPeer?.name || peerAddr)
    : resolvePeerDisplayName({
        peerAddr,
        storedPeer,
        livePeer,
        peerAlive,
        myAddr,
        myName,
        lastPreview: thread.lastPreview || "",
      });

  const program = peerAlive
    ? (livePeer.programKey || storedPeer?.program || null)
    : (storedPeer?.program || null);

  const seenAt = Number(seenMap?.[thread.id]) || 0;
  const unread = Boolean(thread.lastAt && (thread.lastFrom === peerId || addressOfParticipant(thread.lastFrom) === peerAddr) && thread.lastAt > seenAt);

  return {
    threadId: thread.id,
    myId,
    myStoredName: storedMe?.name || null,
    myStoredProgram: storedMe?.program || null,
    peerId,
    peerAddress: peerAddr,
    peerName: name,
    peerProgram: program,
    peerProgramObj: peerAlive ? (livePeer?.program || null) : null,
    status,
    external,
    exited: status === "exited",
    relation: peerAlive ? peerRelation(liveMe, livePeer) : RELATION_OTHER,
    count: Number(thread.count) || 0,
    lastAt: Number(thread.lastAt) || 0,
    lastFrom: thread.lastFrom || null,
    lastPreview: thread.lastPreview || "",
    unread,
  };
}

/** Partition a focused agent's peers into active (live / bots) and exited threads. */
export function partitionPeers(peers) {
  const active = [];
  const exited = [];

  for (const p of Array.isArray(peers) ? peers : []) {
    if (p?.exited) exited.push(p);
    else active.push(p);
  }

  return { active, exited };
}

/**
 * The "This agent" list as drawn: this project's chats, other projects', then closed ones; empty sections are left out.
 * An agent with no project and no workers has nothing to split, so its live chats stay one ACTIVE section.
 * Closed chats stay flat: the store keeps no project for a terminal that is gone.
 */
export function peerSections(peers, liveMe = null) {
  const { active, exited } = partitionPeers(peers);
  const mine = active.filter((p) => p.relation === RELATION_WORKER || p.relation === RELATION_PROJECT);
  const others = active.filter((p) => !mine.includes(p));
  const split = mine.length > 0 || Boolean(liveMe?.project);

  return [
    { id: "mine", label: mine.every((p) => p.relation === RELATION_WORKER) ? "Workers" : "This project", foldable: true, peers: mine },
    split
      ? { id: "others", label: "Other projects", foldable: true, peers: others }
      : { id: "active", label: "Active", foldable: false, peers: others },
    { id: "closed", label: "Closed", foldable: true, peers: exited },
  ].filter((s) => s.peers.length > 0);
}

/** The peers a cursor can land on, in the order they are drawn: folded sections contribute none. */
export function flattenPeerSections(sections, folded = new Set()) {
  return sections.flatMap((s) => (s.foldable && folded.has(s.id) ? [] : s.peers));
}

/**
 * Default landing view for the "This agent" scope:
 * Never auto-open an Exited worker thread. Only auto-open directly when there is 1 single active peer.
 */
export function defaultPeerLanding(peers) {
  const list = Array.isArray(peers) ? peers : [];
  const { active } = partitionPeers(list);

  if (list.length === 1 && active.length === 1) {
    return { showList: false, threadId: active[0].threadId };
  }

  return { showList: true, threadId: null };
}

export function peersForAgent(index, address, liveMap = new Map(), seenMap = {}) {
  if (!index || !address || isHumanParticipant(address)) return [];
  const liveMe = liveMap.get(address) || null;

  // If this tab is currently a plain shell (agent exited), it has no active chats.
  if (liveMe && (liveMe.isShell || !liveMe.isAgent)) return [];

  const list = index.byAddress instanceof Map
    ? (index.byAddress.get(address) || [])
    : Object.values(index.threads || {}).filter((t) => {
        if (!t || isRemoteThread(t) || !t.a || !t.b) return false;
        const aAddr = t.aAddress || addressOfParticipant(t.a);
        const bAddr = t.bAddress || addressOfParticipant(t.b);

        return aAddr === address || bAddr === address;
      });

  const peers = [];

  for (const thread of list) {
    if (isRemoteThread(thread)) continue;
    const aAddr = thread.aAddress || addressOfParticipant(thread.a);
    const bAddr = thread.bAddress || addressOfParticipant(thread.b);

    // Agent-to-agent comms only: skip direct human threads.
    if (isHumanParticipant(thread.a, aAddr) || isHumanParticipant(thread.b, bAddr)) continue;
    const isA = aAddr === address;
    const myId = isA ? thread.a : thread.b;
    const storedMe = index.agents?.[myId] || null;

    if (liveMe && !participantMatchesLive(myId, storedMe, liveMe)) continue;
    peers.push(buildPeer(index, thread, isA, liveMap, seenMap));
  }

  peers.sort((a, b) => (b.lastAt - a.lastAt) || (a.peerName < b.peerName ? -1 : a.peerName > b.peerName ? 1 : 0));

  return peers;
}
