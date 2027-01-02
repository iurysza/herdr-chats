// Store I/O, folder watching, incremental thread loading, image caching, and PID probing for Chats.
import {
  appHome,
  checking,
  exec,
  hc,
  home,
  readTextFile,
  watchFolder,
} from "herdr";
import {
  DEFAULT_MSG_WINDOW,
  SCOPE_COMPUTER,
  defaultPeerLanding,
  isRemoteThread,
  isRemoteThreadId,
  nextLargeThreadEntry,
  nextThreadEntry,
  parseIndex,
  probePidFromHcInfo,
} from "./model.js";
import { IMAGE_CACHE, MAX_CACHED_IMAGES, atReadLimit, sh } from "./main-kit.js";

/** Live updates filtered to relevant files (ignores temp files and unrelated threads). */
export function startFolderWatcher(view, cx) {
  cx.spawn(async (acx) => {
    view.asyncCx = acx;

    for (;;) {
      if (view.closed) return;

      try {
        view.folderWatch = watchFolder(view.storeDir);
        const changed = await view.folderWatch;
        view.folderWatch = null;

        if (view.closed) return;

        if (!Array.isArray(changed) || changed.length === 0) continue;

        let needIndex = false;
        const threads = new Set();

        for (const p of changed) {
          if (p === view.storeDir || p.endsWith("/index.json")) {
            needIndex = true;
          } else if (p.includes("/threads/") && p.endsWith(".jsonl")) {
            const m = /\/threads\/([^/]+)\.jsonl$/.exec(p);

            if (m) threads.add(m[1]);
          }
        }

        // Mark changed background threads stale rather than dropping them: the next read parses only the appended lines.
        for (const id of threads) if (view.threadCache.has(id)) view.staleThreads.add(id);

        if (!needIndex && !threads.size) continue;

        if (!view.isShowing()) {
          // Hidden: remember what changed and read it once, when the panel is shown again.
          const pend = view.pending || (view.pending = { index: false, threads: new Set() });
          pend.index = pend.index || needIndex;

          for (const id of threads) pend.threads.add(id);
          continue;
        }

        await view.applyChanges(acx, needIndex, threads);
      } catch {
        await acx.sleep(3000);
      }
    }
  });
}

/**
 * Non-blocking cross-thread LRU image cache: never deletes another peer's cached
 * images on switch (only evicts beyond MAX_CACHED_IMAGES) and never delays text paint.
 * Always notifies through a live AsyncContext so cached previews paint immediately.
 */
export function queueImageCache(view, messages, cx) {
  if (view.closed || checking()) return;
  const todo = [];

  for (const m of messages) {
    for (const att of m.attachments || []) {
      if (!att?.isImage || !att.path) continue;

      if (view.cachedImages.has(att.path)) {
        // Bump LRU recency.
        const rel = view.cachedImages.get(att.path);
        view.cachedImages.delete(att.path);
        view.cachedImages.set(att.path, rel);
        continue;
      }

      if (view.failedImages.has(att.path) || view.inFlightImages.has(att.path)) continue;
      view.inFlightImages.add(att.path);
      todo.push([att.path, att.name || "image.png"]);

      if (todo.length >= 24) break;
    }

    if (todo.length >= 24) break;
  }

  if (!todo.length) return;

  const dir = `${appHome()}/${IMAGE_CACHE}`;

  const args = todo.flatMap(([src, name]) => [
    src,
    `${view.cacheId}-${++view.cacheSerial}-${String(name).replace(/[^\w.-]/g, "_").slice(-80)}`,
  ]);

  view.runAsync(cx, async (acx) => {
    try {
      const out = await sh(
        `mkdir -p "$1" || exit; d=$1; shift
        while [ "$#" -ge 2 ]; do
          if [ -f "$1" ] && { ln -f "$1" "$d/$2" 2>/dev/null || cp -f "$1" "$d/$2"; }; then printf '%s\\n' "$2"; fi
          shift 2
        done`,
        [dir, ...args],
      );

      if (view.closed) return;
      const copied = new Set(String(out?.stdout || "").split("\n").filter(Boolean));
      let changed = false;

      for (let i = 0; i < args.length; i += 2) {
        const src = args[i];
        const fname = args[i + 1];
        view.inFlightImages.delete(src);

        if (copied.has(fname)) {
          view.cachedImages.set(src, `${IMAGE_CACHE}/${fname}`);
          changed = true;
        } else {
          view.failedImages.add(src);
          changed = true;
        }
      }

      // Evict oldest images past LRU cap.
      const evict = [];

      while (view.cachedImages.size > MAX_CACHED_IMAGES) {
        const oldest = view.cachedImages.entries().next().value;

        if (!oldest) break;
        view.cachedImages.delete(oldest[0]);
        evict.push(`${appHome()}/${oldest[1]}`);
      }

      if (evict.length) exec("rm", ["-f", ...evict]).catch(() => {});

      if (changed) view.notifyAsync(acx);
    } catch {
      for (let i = 0; i < args.length; i += 2) {
        view.inFlightImages.delete(args[i]);
        view.failedImages.add(args[i]);
      }

      view.notifyAsync(acx);
    }
  });
}

/**
 * The next cached entry for a thread file, parsing only what was appended since `prev`. Files over
 * `readTextFile`'s 1 MiB limit keep the newest 200 lines, then follow appends by byte offset.
 * Returns `prev` itself when nothing changed.
 */
export async function readThreadEntry(view, threadId, prev, remote) {
  const file = `${view.storeDir}/threads/${threadId}.jsonl`;
  const opts = { remote, homeDir: home() };

  if (!prev?.large) {
    let raw;

    try {
      raw = await readTextFile(file);
    } catch {
      raw = undefined; // over 1 MiB
    }

    // A file at the 1 MiB read limit may come back cut short: follow it by byte offset instead.
    if (raw !== undefined && !atReadLimit(raw)) {
      return nextThreadEntry(prev, raw, opts);
    }

    prev = null;
  }

  try {
    if (prev?.large) {
      // One snapshot: the size, then the bytes from just before the offset (a line end) up to it.
      const off = prev.byteOffset;

      const res = await sh(
        's=$(wc -c < "$1") || exit 1; echo $s; if [ "$s" -gt "$2" ]; then tail -c +"$2" "$1" | head -c $((s - $2 + 1)); fi',
        [file, String(off)],
      );

      if (res.code === 0) {
        const nl = res.stdout.indexOf("\n");
        const size = Number(res.stdout.slice(0, nl));
        const body = res.stdout.slice(nl + 1);

        if (size === off) return prev;

        // Still the same file when the byte before the offset ends a line; else it was rotated.
        if (size > off && (body[0] === "\n" || body[0] === "}")) return nextLargeThreadEntry(prev, body.slice(1), size, opts);
      }
    }

    const res = await sh('s=$(wc -c < "$1") || exit 1; echo $s; head -c "$s" "$1" | tail -n 200', [file]);

    if (res.code !== 0) return prev;
    const nl = res.stdout.indexOf("\n");

    return nextLargeThreadEntry(null, res.stdout.slice(nl + 1), Number(res.stdout.slice(0, nl)) || 0, opts);
  } catch {
    return prev;
  }
}

/** Probe live foreground agent PID via `hc get --json` (cached 4s) to catch same-harness restarts. */
export function probeFgPid(view, address, cx, force = false) {
  if (!address || address === "human" || view.closed || checking()) return;
  const lastAt = view.fgPidCheckedAt.get(address) || 0;

  if (!force && Date.now() - lastAt < 4000) return;

  if (view.probingPids.has(address)) return;
  view.probingPids.add(address);
  view.runAsync(cx, async (acx) => {
    try {
      const res = await hc(["get", "--json", address]);
      view.probingPids.delete(address);

      if (view.closed) return;
      view.fgPidCheckedAt.set(address, Date.now());
      let nextPid = null;

      if (res?.code === 0 && res.stdout) {
        try {
          nextPid = probePidFromHcInfo(JSON.parse(res.stdout));
        } catch { /* ignore */ }
      }

      const prev = view.fgPids.has(address) ? view.fgPids.get(address) : undefined;
      view.fgPids.set(address, nextPid);

      if (prev !== nextPid) view.notifyAsync(acx);
    } catch {
      view.probingPids.delete(address);
    }
  });
}

/** index.json's text, null when there is none, or undefined when it can't be read right now. */
export async function readIndexText(view) {
  const file = `${view.storeDir}/index.json`;

  try {
    const raw = await readTextFile(file);

    if (!atReadLimit(raw)) return raw;
  } catch { /* over the limit, like a cut-short read: fall through */ }

  // exec takes up to 8 MiB.
  try {
    const res = await exec("cat", [file]);

    return res.code === 0 ? res.stdout : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Singleflight: a reload asked for while one runs is not dropped (that lost index writes landing
 * mid-read); it runs once more after, with any thread refresh it asked for.
 */
export async function reloadIndex(view, cx, forceThreadRefresh = false) {
  if (view.closed) return;

  if (view.reloadingIdx) {
    view.reloadAgain = { force: Boolean(view.reloadAgain?.force || forceThreadRefresh) };

    return;
  }

  view.reloadingIdx = true;

  try {
    let force = forceThreadRefresh;

    for (;;) {
      await reloadIndexOnce(view, cx, force);

      if (!view.reloadAgain || view.closed) break;
      force = view.reloadAgain.force;
      view.reloadAgain = null;
    }
  } finally {
    view.reloadingIdx = false;
  }
}

export async function reloadIndexOnce(view, cx, forceThreadRefresh) {
  view.applyFocusAndJump();
  // A failed read keeps the index already on screen.
  const read = await view.readIndexText();
  const rawIdx = read === undefined ? view.lastRawIdx : read;

  if (view.closed) return;

  const firstLoad = !view.loadedOnce;
  view.loadedOnce = true;
  const idxChanged = rawIdx !== view.lastRawIdx;

  if (idxChanged) {
    view.lastRawIdx = rawIdx;
    view.index = parseIndex(rawIdx);
    view.indexGen++;
  }

  const peers = view.currentPeers();

  if (view.scopeFor(peers.length) === SCOPE_COMPUTER) {
    if (view.openId) {
      const switched = view.openId !== view.loadedThreadId;
      view.selectedThreadId = view.openId;

      if (idxChanged || switched || forceThreadRefresh) await view.refreshThreadFromDisk(view.openId, cx);
    }

    if (idxChanged || firstLoad) cx.notify();

    return;
  }

  if (peers.length === 0) {
    if (firstLoad || view.selectedThreadId !== null || view.messages.length > 0) {
      view.selectedThreadId = null;
      view.messages = [];
      view.loadedThreadId = null;
      cx.notify();
    }

    return;
  }

  const landing = defaultPeerLanding(peers);
  const showList = view.showAll !== null ? view.showAll : landing.showList;

  if (showList && !view.jumpPeerAddress) {
    if (idxChanged || firstLoad) cx.notify();

    return;
  }

  const hit =
    peers.find((p) => p.threadId === view.selectedThreadId) ||
    (view.jumpPeerAddress ? peers.find((p) => p.peerAddress === view.jumpPeerAddress) : null) ||
    (landing.threadId ? peers.find((p) => p.threadId === landing.threadId) : null);

  if (!hit) {
    if (idxChanged) cx.notify();

    return;
  }

  const switched = hit.threadId !== view.loadedThreadId;
  view.selectedThreadId = hit.threadId;
  view.jumpPeerAddress = null;

  if (idxChanged || switched || forceThreadRefresh) {
    await view.refreshThreadFromDisk(hit.threadId, cx);
  }
}

/** Instant switch from in-memory cache + non-blocking disk refresh. */
export function selectThread(view, threadId, cx) {
  view.selectedThreadId = threadId;
  view.peerCursorId = threadId;
  view.showAll = false;
  view.msgWindow = DEFAULT_MSG_WINDOW;
  view.hot = null;
  view.selMsgId = null;
  view.inspecting = false;
  view.pendingScrollEnd = true;
  view.expandedMsgs.clear();

  const cached = view.threadCache.get(threadId);

  if (cached) {
    view.messages = cached.messages;
    view.loadedThreadId = threadId;
    view.queueImageCache(cached.messages, cx);
    const tInfo = view.index?.threads?.[threadId];

    if (tInfo?.lastAt) view.markSeen(threadId, tInfo.lastAt);

    if (view.kbFocus) view.listFocus.focus();
    cx.notify();
  } else {
    // Paint switched peer tab immediately while disk read runs.
    view.messages = [];
    view.loadedThreadId = threadId;

    if (view.kbFocus) view.listFocus.focus();
    cx.notify();
  }

  view.runAsync(cx, (acx) => view.refreshThreadFromDisk(threadId, acx));
}

/**
 * Bring a thread's cache up to date and show it if it is still the selected one. Singleflight per
 * thread: a call while a read of the same thread is running asks that read to go once more instead
 * of starting a second one, so a burst of appends costs at most two reads.
 */
export async function refreshThreadFromDisk(view, threadId, cx) {
  if (!threadId || view.closed) return;

  if (view.refreshing.has(threadId)) {
    view.refreshing.set(threadId, true);

    return;
  }

  view.loadingThreadId = threadId;

  try {
    do {
      view.refreshing.set(threadId, false);
      view.staleThreads.delete(threadId);
      const remote = isRemoteThread(view.index?.threads?.[threadId]) || isRemoteThreadId(threadId);
      const prev = view.threadCache.get(threadId) || null;
      const next = await view.readThreadEntry(threadId, prev, remote);

      if (view.closed) return;

      if (next && next !== prev) view.putThreadCache(threadId, next);

      // Dropped on a thread switch: the read still warmed the cache, but it paints nothing.
      if (view.selectedThreadId !== threadId || !next) continue;
      const tInfo = view.index?.threads?.[threadId];

      if (tInfo?.lastAt) view.markSeen(threadId, tInfo.lastAt);

      if (view.loadedThreadId === threadId && view.messages === next.messages) continue;
      view.messages = next.messages;
      view.loadedThreadId = threadId;
      // Paint text immediately, then cache any uncached images asynchronously.
      view.notifyAsync(cx);
      view.queueImageCache(next.messages, cx);
    } while (view.refreshing.get(threadId) && !view.closed);
  } finally {
    view.refreshing.delete(threadId);

    if (view.loadingThreadId === threadId) view.loadingThreadId = null;
  }
}

/** Load a thread the render pass wants shown, from cache when it can. */
export function ensureLoaded(view, threadId, cx) {
  if (!threadId || threadId === view.loadedThreadId || threadId === view.loadingThreadId || checking()) return;
  const cached = view.threadCache.get(threadId);
  view.selectedThreadId = threadId;
  view.jumpPeerAddress = null;

  if (cached) {
    view.messages = cached.messages;
    view.loadedThreadId = threadId;
    view.queueImageCache(cached.messages, cx);
  }

  if (!cached || view.staleThreads.has(threadId)) {
    if (!cached) view.loadingThreadId = threadId;
    cx.spawn((acx) => view.refreshThreadFromDisk(threadId, acx));
  }
}
