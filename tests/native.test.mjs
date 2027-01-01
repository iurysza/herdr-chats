// The native logger (blood/) against the JS one (bin/log-hc.mjs): the same sends into copies of the
// same store must leave the same bytes, apart from the time and the random part of an ID.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { appendEvent, readIndex } from "../lib/store.mjs";

const BIN = path.resolve(import.meta.dirname, "../bin");
const NATIVE = path.join(BIN, "log-hc");
const skip = fs.existsSync(NATIVE) ? false : "run scripts/build-blood.sh first";

const TERMINALS = {
  t12: { address: "t12", pid: 100, foreground: { pid: 512, name: "pi", cwd: "/w/a" }, labels: { where: "Demo / Lead Agent", "pi.session.file": " /s/a.jsonl " }, status: { app: "pi" }, turn: 2 },
  t14: { address: "t14", pid: 200, foreground: { pid: 614, name: "claude" }, labels: { where: "Demo / 👑 Réviewer" }, status: { app: "claude-code" }, cwd: "/w/b", turn: 1 },
  upper: { address: "T12", pid: 7, foreground: { pid: 8, name: "node" }, argv: ["/opt/bin/codex", "x"], name: "ünder_way", labels: {} },
  kid: { address: "t2x0", pid: 20, parent: "t12", name: "chat-ui_polish", foreground: { pid: 20, name: "node" }, argv: ["pi"], labels: { where: "Demo / Lead Agent" }, status: { app: "pi" } },
  role: { address: "t2x1", pid: 21, name: "3", labels: { "project.role": "worker", where: "Demo / Lead" }, status: { app: "Antigravity" }, turn: "4" },
  titled: { address: "t2x2", pid: 22, name: "x", labels: { "project.title": " Fixes & \"more\" " }, foreground: { pid: 23, name: "OpenCode" }, turn: null },
  named: { address: "vps/t3", pid: 1, name: "grokbot-bridge", labels: null, status: { app: "pi" } },
  bare: { address: "t5", pid: 1, title: " A title ", foreground: { pid: 9, name: "Vim" } },
  zsh: { address: "t99", pid: 900, foreground: { pid: 900, name: "zsh" }, status: null },
  person: { address: "human", status: { app: "pi" } },
};

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chats-native-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [ref, info] of Object.entries(TERMINALS)) fs.writeFileSync(path.join(dir, `${ref}.json`), JSON.stringify(info));
  fs.writeFileSync(path.join(dir, "junk.json"), "not json");
  fs.writeFileSync(path.join(dir, "hc"), `#!/bin/sh\n[ "$1" = get ] || exit 0\n[ "$HERDR_CHATS_DISABLE" = 1 ] || exit 3\ncat "${dir}/$3.json" 2>/dev/null\n`, { mode: 0o755 });
  return dir;
}

const envFor = (store, extra) => ({ ...process.env, HC_TERMINAL_ID: "t12", HERDR_CHATS_BOT: "", HERDR_CHATS_DIR: store, ...extra });

function log(dir, logger, store, args, extra = {}) {
  const argv = [path.join(dir, "hc"), ...args];
  const opts = { encoding: "utf8", cwd: dir, env: envFor(store, extra) };
  return logger === "js" ? spawnSync(process.execPath, [path.join(BIN, "log-hc.mjs"), ...argv], opts) : spawnSync(NATIVE, argv, opts);
}

/** Every file of a store, with this run's times and random IDs replaced. */
function snapshot(store, since) {
  const out = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(store, rel), { withFileTypes: true })) {
      const p = path.join(rel, e.name);
      if (e.isDirectory()) walk(p);
      else {
        out[p] = fs.readFileSync(path.join(store, p), "utf8")
          .replace(/m_(\d{13})_[a-z0-9]{1,4}/g, (m, ts) => (Number(ts) >= since ? "m_ID" : m))
          .replace(/\b\d{13}\b/g, (ts) => (Number(ts) >= since ? "NOW" : ts));
      }
    }
  };
  if (fs.existsSync(store)) walk("");
  return out;
}

function bothMatch(dir, seed, sends) {
  const since = Date.now();
  const shots = ["js", "native"].map((logger) => {
    const store = path.join(dir, `store-${logger}`);
    fs.rmSync(store, { recursive: true, force: true });
    if (seed) fs.cpSync(seed, store, { recursive: true });
    for (const [args, extra] of sends) {
      const r = log(dir, logger, store, args, extra);
      assert.equal(r.status, 0, `${logger} ${JSON.stringify(args)}: ${r.stderr}`);
    }
    return snapshot(store, since);
  });
  assert.deepEqual(shots[1], shots[0]);
  return shots[1];
}

const outside = (bot = "") => ({ HC_TERMINAL_ID: "", HERDR_CHATS_BOT: bot });

const SENDS = [
  [["send", "t14", "plain"]],
  [["send", "t14", "Line 1\nLine 2\r\n\ttab \"quoted\" 'single' \\back\\ $HOME `x` <b>&amp;</b>"]],
  [["send", "t14", "emoji 😀 é \u2028 \u00a0nbsp \u0001\u001b[0m\u007f\b\f"]],
  [["send", "t14", ""]],
  [["send", "t14", "  \n "]],
  [["send", "t14", "two", "words", "--force", "--if", "idle", "--timeout=3", "--json"]],
  [["--json", "send", "--wait", "t14", "--", "-dash", "--help"]],
  [["send", "t14", "x".repeat(139) + "😀 cut inside a pair"]],
  [["send", "t14", "y".repeat(140)]],
  [["send", "t14", "z".repeat(3998) + "😀 event text is cut inside a pair"]],
  [["send", "t14", "é".repeat(4001)]],
  [["send", "--help"]], [["send", "t14"]], [["ls"]], [["-V", "send", "t14", "x"]], [[]],
  ...["upper", "kid", "role", "titled", "named", "bare", "zsh", "person", "junk", "gone/x y", "t12", "human"].map((ref) => [["send", ref, `to ${ref}`]]),
  ...["kid", "upper", "zsh", "gone", "named"].map((ref) => [["send", "t14", `from ${ref}`], { HC_TERMINAL_ID: ref }]),
  [["put", "t14", "hc"]], [["put", "t14", "./sub/../shot \"1\".PNG"]], [["put", "t14", "/nope/.png"]], [["put", "t14", "/nope/a.tar.gz/"]], [["put", "t14", "/"]],
  [["put", "t14", "hc"], outside()],
  [["send", "t14", "from a person"], outside()],
  [["send", "t14", " [hal task jh1]  scan\nroles "], outside()],
  [["send", "t14", "no tag"], outside("Seek Deep")],
  [["send", "t14", "[hal task 9] tagged"], outside("grokbot/My Bot")],
  [["send", "t14", `[hal note n] ${"w".repeat(4100)}`], outside()],
  [["send", "zsh", "[hal task 1] to a shell"], outside()],
  ...[
    "[grokbot task t42] a", "[GrokBot/HAL TASK a b] c", "[grokbot:new_bot.x note 1] d", "[seekdeep task 1] e", "[deep-seek task 1] f",
    "[lead:beta task 1] g", "[vps/t3 task 1] h", "[hal task ] i", "[hal task 1]", "[hal tasks 1] j", "[hal  task\u00a01] k", "[my-bot task 1] l",
    "[from hal task:tsk_1 card:c] m", "[FYI from Seek Deep card:c] n", "[from the meeting] o", "[from lead task:1] p", "[from t12] q",
    "[from wing man] r", "[from hal task:] s", "[from grokbot/hal task:7] t", "[from Nova] u", "[from]x", "[fyi  from hal]", "[from a/b] v",
    "[from hal task:1\n] w", "[hal task 1\n2] x", "[human task 1] y", "[grokbot-bridge task 1] z", "[-hal task 1] a", `[${"b".repeat(33)} task 1] b`,
    "[from hal] [nested] c", "[] d", "[from task:1] e", "[hal task [2] f",
  ].map((text) => [["send", "t14", text], outside()]),
];

test("both loggers leave the same bytes for every kind of send", { skip }, (t) => {
  const dir = sandbox(t);
  for (const send of SENDS) bothMatch(dir, null, [send]);
  const files = bothMatch(dir, null, SENDS);
  assert.ok(Object.keys(files).length > 10);
});

test("both loggers update an existing index the same way", { skip }, (t) => {
  const dir = sandbox(t);
  const seed = path.join(dir, "seed");
  appendEvent(seed, { id: "one", ts: 1000, fromAddress: "t12", fromFgPid: 512, fromName: "Old", fromTurn: 9, toAddress: "t14", toFgPid: 614, toName: "Old 2", toCwd: "/kept", text: "earlier" });
  const file = path.join(seed, "index.json");
  const idx = readIndex(seed);
  idx.agents["t12@512"].extra = { note: "é\n", list: [1, 2.5, null] };
  idx.agents["t14@614"].turn = 2.5;
  idx.threads["tt-abc-dm-1"] = { id: "tt-abc-dm-1", type: "dm", members: [{ id: null }], lastPreview: "x\ud83d…" };
  idx.updatedAt = 99999999999999;
  idx.threads["t12@512--t14@614"].lastAt = 88888888888888;
  const sends = [[["send", "t14", "hi"]], [["send", "kid", "hi"]], [["put", "t14", "hc"]], [["send", "t12", "back"], { HC_TERMINAL_ID: "t14" }]];
  for (const body of [JSON.stringify(idx), "{ not json", "", "[]", "null", '{"agents":{},"threads":"x","updatedAt":"12"}', '{"agents":{"t12@512":null,"t14@614":{"turn":null}}}']) {
    fs.writeFileSync(file, body);
    bothMatch(dir, seed, sends);
  }

  // The one deliberate difference: JS keeps an array here and so drops every agent it adds.
  // The Go writer starts a new object, and so does this one.
  const store = path.join(dir, "array");
  fs.mkdirSync(store);
  fs.writeFileSync(path.join(store, "index.json"), '{"agents":[],"threads":[]}');
  log(dir, "native", store, ["send", "t14", "hi"]);
  assert.deepEqual(Object.keys(readIndex(store).agents), ["t12@512", "t14@614"]);
});

test("both loggers agree on a copy of this Mac's store", { skip: skip || (fs.existsSync(path.join(os.homedir(), ".local/state/herdr-chats/index.json")) ? false : "no store here") }, (t) => {
  const dir = sandbox(t);
  const seed = path.join(dir, "seed");
  fs.mkdirSync(seed);
  fs.copyFileSync(path.join(os.homedir(), ".local/state/herdr-chats/index.json"), path.join(seed, "index.json"));
  bothMatch(dir, seed, [[["send", "t14", "one"]], [["send", "kid", "two"]], [["put", "t14", "hc"]]]);
});

test("writers in both languages share the lock and lose nothing", { skip }, async (t) => {
  const dir = sandbox(t);
  const store = path.join(dir, "store");
  const argv = [path.join(dir, "hc"), "send", "t14"];
  const runs = Array.from({ length: 24 }, (_, i) => new Promise((resolve) => {
    const [cmd, args] = i % 4 === 0 ? [process.execPath, [path.join(BIN, "log-hc.mjs"), ...argv, `js ${i}`]] : [NATIVE, [...argv, `native ${i}`]];
    spawn(cmd, args, { env: envFor(store), stdio: "ignore" }).on("close", resolve);
  }));
  assert.deepEqual(new Set(await Promise.all(runs)), new Set([0]));
  const lines = fs.readFileSync(path.join(store, "threads/t12@512--t14@614.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).text);
  assert.equal(new Set(lines).size, 24);
  assert.equal(readIndex(store).threads["t12@512--t14@614"].count, 24);
  assert.deepEqual(fs.readdirSync(store).sort(), ["events", "index.json", "threads"]);
});

test("a held lock is waited for, respected and broken only when stale", { skip }, (t) => {
  const dir = sandbox(t);
  const store = path.join(dir, "store");
  const lock = path.join(store, ".index.lock");
  fs.mkdirSync(store);
  const count = () => readIndex(store).threads["t12@512--t14@614"]?.count;

  fs.writeFileSync(lock, "1\n");
  let start = Date.now();
  assert.equal(log(dir, "native", store, ["send", "t14", "held"]).status, 0);
  assert.ok(Date.now() - start >= 800);
  assert.equal(count(), 1); // logged without the lock, as the other writers do
  assert.equal(fs.readFileSync(lock, "utf8"), "1\n"); // and someone else's lock is still theirs

  const old = new Date(Date.now() - 6000);
  fs.utimesSync(lock, old, old);
  start = Date.now();
  assert.equal(log(dir, "native", store, ["send", "t14", "stale"]).status, 0);
  assert.ok(Date.now() - start < 700);
  assert.equal(count(), 2);
  assert.equal(fs.existsSync(lock), false);
});

test("a failed log is one line on stderr and never changes the send", { skip }, (t) => {
  const dir = sandbox(t);
  const run = (extra) => spawnSync(path.join(BIN, "hc"), ["send", "t14", "x"], { encoding: "utf8", env: { ...envFor("/dev/null/nope"), HERDR_CHATS_REAL_HC: path.join(dir, "hc"), ...extra } });
  const r = run();
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^hc: delivered, but not logged in Herdr Chats: .+\n$/);

  // An index that cannot be read is kept, not replaced by an empty one.
  const store = path.join(dir, "store");
  fs.mkdirSync(path.join(store, "index.json"), { recursive: true });
  const kept = run({ HERDR_CHATS_DIR: store });
  assert.equal(kept.status, 0);
  assert.match(kept.stderr, /not logged/);
  assert.ok(fs.statSync(path.join(store, "index.json")).isDirectory());
  assert.equal(fs.existsSync(path.join(store, ".index.lock")), false);
});

test("the shim needs no JS runtime, and HERDR_CHATS_LOGGER=js goes back to it", { skip }, (t) => {
  const dir = sandbox(t);
  const links = path.join(dir, "links");
  fs.mkdirSync(links);
  for (const f of ["hc", "log-hc"]) fs.symlinkSync(path.join(BIN, f), path.join(links, f));
  const run = (store, extra) => spawnSync(path.join(links, "hc"), ["send", "t14", "x"], { env: { ...envFor(path.join(dir, store)), HERDR_CHATS_REAL_HC: path.join(dir, "hc"), PATH: "/usr/bin:/bin", ...extra } });
  run("a");
  assert.equal(fs.existsSync(path.join(dir, "a/index.json")), true);
  run("b", { HERDR_CHATS_LOGGER: "js" });
  assert.equal(fs.existsSync(path.join(dir, "b/index.json")), false); // no runtime on this PATH
  run("c", { HERDR_CHATS_LOGGER: "js", PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` });
  assert.equal(fs.existsSync(path.join(dir, "c/index.json")), true);
});
