import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { readEvents, sanitizeMeta } from "../lib/events.mjs";
import { appendEvent, readIndex } from "../lib/store.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const script = path.join(ROOT, "bin/log-chat.mjs");
const grokbot = path.join(ROOT, "bin/log-grokbot.mjs");

const FAKE_HC = `#!/bin/sh
[ "$HERDR_CHATS_DISABLE" = "1" ] || exit 9
[ "$1 $2" = "get --json" ] || exit 9
case "$3" in
  t12|lead) echo '{"address":"t12","pid":100,"foreground":{"pid":512,"name":"pi","cwd":"/w"},"labels":{"proj.title":"Demo Lead","pi.session.file":"/s/a.jsonl"},"status":{"app":"pi"},"turn":2}';;
  t14) echo '{"address":"t14","pid":200,"foreground":{"pid":614,"name":"claude"},"name":"diff-review","parent":"t12","status":{"app":"claude-code"},"turn":1}';;
  t99) echo '{"address":"t99","pid":900,"foreground":{"pid":900,"name":"zsh"},"status":null,"turn":0}';;
  slow) exec sleep 5;;
  *) echo "not found" >&2; exit 1;;
esac
`;

function withStore(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-chats-log-chat-"));
  const hc = path.join(tmp, "hc");
  fs.writeFileSync(hc, FAKE_HC, { mode: 0o755 });
  const store = path.join(tmp, "store");
  const env = { ...process.env, HERDR_CHATS_DIR: store, HERDR_CHATS_REAL_HC: hc };

  for (const k of ["HERDR_CHATS_DISABLE", "HC_TERMINAL_ID"]) delete env[k];

  const log = (input, extra = {}) => {
    const r = spawnSync(process.execPath, [script], {
      input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", env: { ...env, ...extra },
    });

    assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
  };

  const thread = (id) => fs.readFileSync(path.join(store, "threads", `${id}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const done = () => fs.rmSync(tmp, { recursive: true, force: true });
  let result;

  try { result = fn({ store, env, log, thread }); } catch (err) { done(); throw err; }

  if (result?.finally) return result.finally(done);
  done();
}

const nothingLogged = (store) => {
  assert.equal(fs.existsSync(path.join(store, "index.json")), false);
  assert.equal(fs.existsSync(path.join(store, "threads")), false);
};

test("terminal endpoints resolve through hc get and keep transport and meta everywhere", () => withStore(({ store, log, thread }) => {
  log({
    id: "msg1", ts: 1_800_000_000_000, transport: "proj-report",
    from: { terminal: "t14" }, to: { terminal: "lead", name: "ignored when live" },
    text: "All green", meta: { project: "demo", taskId: "tsk_1", cardId: "crd_1", apiKey: "SECRETKEY" },
  });
  const pair = "t12@512--t14@614";
  const idx = readIndex(store);
  assert.deepEqual(Object.keys(idx.threads), [pair]);
  assert.equal(idx.threads[pair].lastTransport, "proj-report");
  assert.equal(idx.threads[pair].type, undefined); // still a 1:1 thread for older readers
  assert.equal(idx.agents["t12@512"].name, "Demo Lead");
  assert.equal(idx.agents["t12@512"].sessionId, "/s/a.jsonl");
  assert.equal(idx.agents["t14@614"].name, "Diff Review");
  assert.equal(idx.agents["t14@614"].program, "claude");

  const meta = { project: "demo", taskId: "tsk_1", cardId: "crd_1" };
  const [rec] = thread(pair);
  assert.equal(rec.transport, "proj-report");
  assert.deepEqual(rec.meta, meta);
  const [ev] = readEvents(store);
  assert.equal(ev.id, "proj:msg1");
  assert.equal(ev.transport, "proj-report");
  assert.equal(ev.ts, 1_800_000_000_000);
  assert.deepEqual(ev.meta, meta);
  assert.equal(JSON.stringify([rec, ev, idx]).includes("SECRETKEY"), false);
}));

test("a failed or slow hc get falls back to the given terminal, name and program", () => withStore(({ store, log }) => {
  log({ from: { terminal: "t77", name: "Gone Worker", program: "codex" }, to: { terminal: "slow" }, text: "hi" });
  const idx = readIndex(store);
  assert.deepEqual(Object.keys(idx.threads), ["slow--t77"]);
  assert.equal(idx.agents.t77.name, "Gone Worker");
  assert.equal(idx.agents.t77.program, "codex");
  assert.equal(idx.agents.slow.name, "slow");
  assert.equal(idx.agents.slow.program, null);
}));

test("human, shell, self and incomplete messages are dropped", () => withStore(({ store, log }) => {
  const t12 = { terminal: "t12" };

  for (const [from, to] of [
    [{ terminal: "human" }, t12], [t12, { terminal: "Human" }], [{ actor: "human" }, t12], [{ bot: "human" }, t12],
    [{ terminal: "t99" }, t12], [t12, { terminal: "t99" }],
    [t12, { terminal: "lead" }], // two refs to one terminal
    [{ actor: "proj" }, { actor: "proj" }],
    [{}, t12], [null, t12], [t12, undefined],
  ]) log({ from, to, text: "x" });
  log({ from: t12, to: { terminal: "t14" }, text: "   " });
  log({ from: t12, to: { terminal: "t14" } });
  nothingLogged(store);
}));

test("bad input and HERDR_CHATS_DISABLE=1 write nothing, silently", () => withStore(({ store, log }) => {
  for (const raw of ["", "{nope", "null", "[]", "42", '"text"']) log(raw);
  log({ from: { terminal: "t12" }, to: { terminal: "t14" }, text: "x" }, { HERDR_CHATS_DISABLE: "1" });
  nothingLogged(store);
}));

test("actors are virtual local participants", () => withStore(({ store, log }) => {
  log({ transport: "proj-crew", from: { actor: "clockwork" }, to: { terminal: "t12" }, text: "run", meta: { role: "reviewer", trigger: "schedule" } });
  log({ transport: "proj-watch", from: { actor: "proj watch", name: "Watcher", program: "proj" }, to: { terminal: "t12" }, text: "stuck" });
  const idx = readIndex(store);
  assert.deepEqual(Object.keys(idx.threads).sort(), ["clockwork--t12@512", "proj_watch--t12@512"]);
  assert.equal(idx.agents.clockwork.program, "clockwork");
  assert.equal(idx.agents.clockwork.fgPid, null);
  assert.equal(idx.agents.proj_watch.name, "Watcher");
  assert.deepEqual(readEvents(store).map((e) => e.boundary), ["local<->local", "local<->local"]);
}));

test("a reply to the generic bot goes to the named bot that sent the task", () => withStore(({ store, log, thread }) => {
  const lead = { terminal: "t12" };
  const reply = (taskId) => log({ transport: "proj-reply", from: lead, to: { bot: "grokbot" }, text: `re ${taskId}`, meta: { taskId } });
  log({ transport: "proj-tell", from: { bot: "grokbot/hal" }, to: lead, text: "[from hal task:tsk_h] scan" });
  log({ transport: "proj-tell", from: { bot: "Seek Deep" }, to: lead, text: "no tag here", meta: { taskId: "tsk_s" } });
  reply("tsk_h");
  reply("tsk_s");
  reply("tsk_unknown");
  reply("");
  log({ from: lead, to: { bot: "Wingman" }, text: "explicit", meta: { taskId: "tsk_h" } });
  assert.deepEqual(thread("hal--t12@512").map((r) => r.text), ["[from hal task:tsk_h] scan", "re tsk_h"]);
  assert.deepEqual(thread("seek-deep--t12@512").map((r) => r.text), ["no tag here", "re tsk_s"]);
  assert.deepEqual(thread("grokbot--t12@512").map((r) => r.text), ["re tsk_unknown", "re "].map((s) => s.trim()));
  assert.deepEqual(thread("t12@512--wingman").map((r) => r.text), ["explicit"]);
  assert.deepEqual(readEvents(store).map((e) => e.boundary).slice(0, 3), ["ext->local", "ext->local", "local->ext"]);
}));

test("replays with an id are logged once, also when they race", () => withStore(async ({ store, env, log, thread }) => {
  const msg = { id: "same", transport: "proj-tell", from: { terminal: "t12" }, to: { terminal: "t14" }, text: "once" };
  await Promise.all(Array.from({ length: 6 }, () => new Promise((resolve) => {
    const p = spawn(process.execPath, [script], { env, stdio: ["pipe", "ignore", "ignore"] });
    p.on("close", resolve);
    p.stdin.end(JSON.stringify(msg));
  })));
  log(msg);
  const pair = "t12@512--t14@614";
  assert.equal(thread(pair).length, 1);
  assert.equal(readEvents(store).length, 1);
  assert.equal(readIndex(store).threads[pair].count, 1);
  assert.equal(fs.readFileSync(path.join(store, "events", ".ids"), "utf8"), "proj:same\n");

  const { id, ...noId } = msg;
  log(noId);
  log(noId);
  assert.equal(thread(pair).length, 3);
}));

test("event ID prefixes follow the transport unless the ID already has one", () => withStore(({ store }) => {
  const base = { from: "a1", to: "b1", text: "x", ts: 1_800_000_000_000 };
  appendEvent(store, { ...base, id: "1" });
  appendEvent(store, { ...base, id: "2", toProgram: "grokbot" });
  appendEvent(store, { ...base, id: "3", toProgram: "grokbot", transport: "proj-reply" });
  appendEvent(store, { ...base, id: "proj:tsk:4", transport: "proj-tell" });
  appendEvent(store, { ...base, id: "5", transport: "made-up SECRET" });
  const events = readEvents(store);
  assert.deepEqual(events.map((e) => e.id), ["hc:1", "gb:2", "proj:3", "proj:tsk:4", "hc:5"]);
  assert.equal(events[4].transport, "hc");
  assert.equal(readIndex(store).threads["a1--b1"].lastTransport, "hc");
  assert.equal(fs.readFileSync(path.join(store, "threads", "a1--b1.jsonl"), "utf8").includes("SECRET"), false);
}));

test("meta keeps only known keys and text is clipped", () => {
  assert.equal(sanitizeMeta(null), null);
  assert.equal(sanitizeMeta({ token: "x", project: " ", taskId: { a: 1 } }), null);
  const out = sanitizeMeta({ project: "p".repeat(500), role: "lead\nx", token: "SECRET" });
  assert.deepEqual(Object.keys(out), ["project", "role"]);
  assert.equal(out.project.length, 120);
  assert.equal(out.role, "lead x");
  withStore(({ log, thread }) => {
    log({ from: { actor: "a" }, to: { actor: "b" }, text: "y".repeat(5000) });
    assert.equal(thread("a--b")[0].text.length, 4000);
  });
});

test("log-chat runs through a symlink and install.sh links it", () => withStore(({ store, env }) => {
  const link = path.join(path.dirname(store), "log-chat.mjs");
  fs.symlinkSync(script, link);
  const r = spawnSync(link, [], { input: JSON.stringify({ from: { actor: "a" }, to: { actor: "b" }, text: "hi" }), env });
  assert.equal(r.status, 0);
  assert.deepEqual(Object.keys(readIndex(store).threads), ["a--b"]);
  assert.match(fs.readFileSync(path.join(ROOT, "scripts/install.sh"), "utf8"), /for f in [^\n]*\blog-chat\.mjs\b/);
}));

test("log-grokbot stays quiet under HERDR_CHATS_DISABLE=1", () => withStore(({ store, env }) => {
  const args = [grokbot, "out", '{"task_id":"t1","summary":"hi"}'];
  const base = { ...env, HERDR_GROKBOT_NO_HC: "1" };
  assert.equal(spawnSync(process.execPath, args, { env: { ...base, HERDR_CHATS_DISABLE: "1" } }).status, 0);
  nothingLogged(store);
  assert.equal(spawnSync(process.execPath, args, { env: base }).status, 0);
  assert.equal(Object.keys(readIndex(store).threads).length, 1);
}));
