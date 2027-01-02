import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanPreview,
  cleanPreviewMemo,
  liveFingerprint,
  messageView,
  nextLargeThreadEntry,
  nextThreadEntry,
  parseRemoteThread,
  parseThread,
  seenFingerprint,
  utf8ByteLength,
} from "../mod/nexus-chats/model.js";

const line = (i, extra = {}) => JSON.stringify({ id: `m${i}`, ts: 1_700_000_000_000 + i * 1000, from: i % 2 ? "t1@1" : "t2@2", to: i % 2 ? "t2@2" : "t1@1", kind: "message", text: `hello ${i} ünïcødé 🚀`, ...extra });
const jsonl = (from, to) => Array.from({ length: to - from }, (_, k) => line(from + k)).join("\n") + "\n";

test("appending lines parses only the tail and matches a full parse", () => {
  const a = jsonl(0, 20);
  const prev = nextThreadEntry(null, a);
  assert.deepEqual(prev.messages, parseThread(a));
  const b = a + jsonl(20, 25);
  const next = nextThreadEntry(prev, b);
  assert.deepEqual(next.messages, parseThread(b));
  assert.equal(nextThreadEntry(next, b), next, "unchanged file returns the same entry");
});

test("a half-written last line waits for its newline", () => {
  const a = jsonl(0, 3);
  const partial = a + line(3).slice(0, 10);
  const e1 = nextThreadEntry(null, partial);
  assert.equal(e1.messages.length, 3);
  const e2 = nextThreadEntry(e1, a + line(3) + "\n");
  assert.deepEqual(e2.messages, parseThread(a + line(3) + "\n"));
});

test("truncation or a rewrite of earlier bytes falls back to a full parse", () => {
  const a = jsonl(0, 10);
  const prev = nextThreadEntry(null, a);
  const shorter = jsonl(0, 4);
  assert.deepEqual(nextThreadEntry(prev, shorter).messages, parseThread(shorter));
  const rewritten = jsonl(100, 112);
  assert.deepEqual(nextThreadEntry(prev, rewritten).messages, parseThread(rewritten));
});

test("edits and deletes in appended lines apply to earlier messages", () => {
  const a = jsonl(0, 5);
  const prev = nextThreadEntry(null, a);
  const b = a + JSON.stringify({ kind: "edit", id: "m2", text: "edited" }) + "\n" + JSON.stringify({ kind: "delete", id: "m3" }) + "\n";
  assert.deepEqual(nextThreadEntry(prev, b).messages, parseThread(b));
});

test("remote threads stay incremental too", () => {
  const a = jsonl(0, 6);
  const prev = nextThreadEntry(null, a, { remote: true });
  const b = a + jsonl(6, 9);
  assert.deepEqual(nextThreadEntry(prev, b, { remote: true }).messages, parseRemoteThread(b));
});

test("large files follow a byte offset across appends", () => {
  const head = jsonl(0, 8);
  const first = nextLargeThreadEntry(null, head, utf8ByteLength(head));
  assert.equal(first.byteOffset, utf8ByteLength(head));
  assert.equal(first.messages.length, 8);
  const more = jsonl(8, 11);
  const next = nextLargeThreadEntry(first, more, utf8ByteLength(head + more));
  assert.equal(next.byteOffset, utf8ByteLength(head + more));
  assert.deepEqual(next.messages, parseThread(head + more));
  // A partial line stays unconsumed until it ends.
  const partial = line(11).slice(0, 7);
  assert.equal(nextLargeThreadEntry(next, partial, 0), next);
});

test("memo helpers return the same values as the uncached functions", () => {
  const text = "[agent-infra task:x status:done] Shipped.\n\n" + "word ".repeat(2000);
  assert.deepEqual(cleanPreviewMemo(text), cleanPreview(text));
  assert.equal(cleanPreviewMemo(text), cleanPreviewMemo(text));
  const m = { id: "x", text };
  const v = messageView(m);
  assert.equal(messageView(m), v);
  assert.equal(v.parsed.structured, true);
  assert.ok(v.blocks(false).length > 0);
});

test("fingerprints change only when the inputs change", () => {
  const live = new Map([["t1", { address: "t1", name: "a", status: "idle" }]]);
  const k = liveFingerprint(live);
  assert.equal(liveFingerprint(new Map([["t1", { address: "t1", name: "a", status: "idle" }]])), k);
  assert.notEqual(liveFingerprint(new Map([["t1", { address: "t1", name: "a", status: "working" }]])), k);
  // Same content -> same key (shared() hands back a fresh copy each call). Key order may differ, which only costs a recompute.
  assert.equal(seenFingerprint({ a: 1, b: 2 }), seenFingerprint({ a: 1, b: 2 }));
  assert.notEqual(seenFingerprint({ a: 1 }), seenFingerprint({ a: 2 }));
});
