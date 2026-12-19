import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MAX_EVENT_TEXT,
  appendCanonicalEvent,
  clipEventText,
  eventsFileFor,
  hasEventId,
  normalizeEvent,
  readEvents,
  server8,
  talktoMessageEventId,
  talktoThreadId,
  talktoWakeEventId,
} from "../lib/events.mjs";
import { appendEvent, appendTalkToEvent, pairIdFor, readIndex } from "../lib/store.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "herdr-chats-events-"));
const SERVER = "0a1b2c3d-1111-4222-8333-444455556666";

test("stable IDs and thread IDs derive from the server and message, not from constants", () => {
  assert.equal(server8(SERVER), "0a1b2c3d");
  assert.equal(talktoMessageEventId(SERVER, "m-1"), "tt:0a1b2c3d:m-1");
  assert.equal(talktoWakeEventId(SERVER, "m-1", "t9@77"), "tt-wake:0a1b2c3d:m-1:t9@77");
  assert.equal(talktoThreadId(SERVER, "dm", "conv-a"), "tt-0a1b2c3d-dm-conv-a");
  assert.equal(talktoThreadId(SERVER, "channel", "conv-b"), "tt-0a1b2c3d-ch-conv-b");
  assert.notEqual(talktoThreadId("ffffffff-0000", "dm", "conv-a"), talktoThreadId(SERVER, "dm", "conv-a"));
});

test("normalizeEvent coerces shape and clips text to 4000 characters", () => {
  const ev = normalizeEvent({ id: "x:1", transport: "nope", kind: "weird", boundary: "sideways", text: "a".repeat(MAX_EVENT_TEXT + 50), extra: 1 }, 1234);
  assert.equal(ev.transport, "hc");
  assert.equal(ev.kind, "message");
  assert.equal(ev.boundary, "local<->local");
  assert.equal(ev.ts, 1234);
  assert.equal(ev.observedAt, 1234);
  assert.equal(ev.text.length, MAX_EVENT_TEXT);
  assert.equal("extra" in ev, false);
  assert.equal(clipEventText("short"), "short");
  assert.equal(clipEventText(null), "");
});

test("the canonical log is append-only, one file per UTC day, and dedupes by stable ID", () => {
  const dir = tmp();
  const day1 = Date.UTC(2026, 0, 2, 23, 59, 0);
  const day2 = Date.UTC(2026, 0, 3, 0, 1, 0);
  assert.equal(appendCanonicalEvent(dir, { id: "tt:a:1", transport: "talkto", observedAt: day1, text: "one" }, { dedupe: true }).appended, true);
  assert.equal(appendCanonicalEvent(dir, { id: "tt:a:1", transport: "talkto", observedAt: day2, text: "again" }, { dedupe: true }).appended, false);
  assert.equal(appendCanonicalEvent(dir, { id: "tt:a:2", transport: "talkto", observedAt: day2, text: "two" }, { dedupe: true }).appended, true);
  assert.equal(hasEventId(dir, "tt:a:1"), true);
  assert.equal(hasEventId(dir, "tt:a:"), false);
  assert.equal(hasEventId(dir, "tt:a:11"), false);
  assert.equal(path.basename(eventsFileFor(dir, day1)), "2026-01-02.jsonl");
  assert.deepEqual(fs.readdirSync(path.join(dir, "events")).filter((f) => f.endsWith(".jsonl")).sort(), ["2026-01-02.jsonl", "2026-01-03.jsonl"]);
  assert.deepEqual(readEvents(dir).map((e) => e.text), ["one", "two"]);
  assert.deepEqual(readEvents(dir, "2026-01-03").map((e) => e.id), ["tt:a:2"]);
});

test("hc and bot writes keep their 1:1 projection and also land in the canonical log", () => {
  const dir = tmp();
  appendEvent(dir, { from: "t12", fromFgPid: 4201, to: "t14", toFgPid: 5300, fromName: "Planner", toName: "Builder", fromProgram: "pi", toProgram: "codex", kind: "message", text: "hello", ts: 1_800_000_000_000 });
  appendEvent(dir, { from: "t12", fromFgPid: 4201, to: "relaybot", toName: "RelayBot", toProgram: "grokbot", kind: "message", text: "ask the bot", ts: 1_800_000_001_000 });
  appendEvent(dir, { from: "relaybot", to: "t12", toFgPid: 4201, fromName: "RelayBot", fromProgram: "grokbot", kind: "message", text: "bot says hi", ts: 1_800_000_002_000 });

  const idx = readIndex(dir);
  const pair = pairIdFor("t12@4201", "t14@5300");
  assert.equal(idx.threads[pair].a, "t12@4201");
  assert.equal(idx.threads[pair].b, "t14@5300");
  assert.equal(idx.threads[pair].type, undefined); // the 1:1 shape other readers rely on is untouched
  assert.ok(fs.existsSync(path.join(dir, "threads", `${pair}.jsonl`)));

  const events = readEvents(dir);
  assert.deepEqual(events.map((e) => [e.transport, e.boundary]), [
    ["hc", "local<->local"],
    ["grokbot-webhook", "local->ext"],
    ["hc", "ext->local"],
  ]);
  assert.ok(events[0].id.startsWith("hc:"));
  assert.ok(events[1].id.startsWith("gb:"));
  assert.equal(events[0].conversation.type, "local");
  assert.equal(events[0].conversation.id, pair);
  assert.equal(events[1].local.address, "t12");
  assert.equal(events[2].local.address, "t12"); // the local side, though the bot sent it
});

test("appendTalkToEvent projects DMs and channels, dedupes, and upgrades a held summary", () => {
  const dir = tmp();
  const remote = (messageId) => ({ serverId: SERVER, serverName: "pod", conversationId: "c-ch", messageId, senderId: "p-1", senderName: "Ada", agentType: "codex" });
  const conversation = { type: "channel", id: "c-ch", name: "#ops" };
  const held = appendTalkToEvent(dir, { id: `tt-held:${server8(SERVER)}:m1`, ts: 5000, observedAt: 5000, kind: "message", boundary: "ext->local", from: { id: "p-1", name: "Ada" }, conversation, remote: remote("m1"), text: "first li", partial: true });
  assert.equal(held.threadId, "tt-0a1b2c3d-ch-c-ch");
  const full = { id: talktoMessageEventId(SERVER, "m1"), ts: 4000, observedAt: 6000, kind: "message", boundary: "ext->local", from: { id: "p-1", name: "Ada", agentType: "codex" }, conversation, remote: remote("m1"), text: "first line, in full" };
  assert.equal(appendTalkToEvent(dir, full).appended, true);
  assert.equal(appendTalkToEvent(dir, full).appended, false);

  const thread = readIndex(dir).threads["tt-0a1b2c3d-ch-c-ch"];
  assert.equal(thread.type, "channel");
  assert.equal(thread.transport, "talkto");
  assert.equal(thread.conversationName, "#ops");
  assert.equal(thread.count, 1); // summary + full text is one message
  assert.equal(thread.a, undefined);
  assert.deepEqual(thread.members, [{ id: "p-1", name: "Ada", agentType: "codex" }]);
  assert.equal(fs.readFileSync(path.join(dir, "threads", "tt-0a1b2c3d-ch-c-ch.jsonl"), "utf8").trim().split("\n").length, 2);
  assert.equal(readEvents(dir).length, 2);
});
