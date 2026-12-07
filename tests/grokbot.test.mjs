import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { readIndex } from "../lib/store.mjs";
import { buildEvent, parseInboundBotMessage, resolveBot } from "../bin/log-grokbot.mjs";

const script = path.resolve(import.meta.dirname, "../bin/log-grokbot.mjs");
const shim = path.resolve(import.meta.dirname, "../bin/hc");

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-chats-grok-"));
  try { fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function makeFakeHc(tmp) {
  const fakeHc = path.join(tmp, "fake-hc");
  fs.writeFileSync(
    fakeHc,
    `#!/bin/sh
if [ "$1" = "get" ]; then
  if [ "$3" = "grokbot-bridge" ] || [ "$3" = "t1tr" ]; then
    echo '{"address":"t1tr","name":"grokbot-bridge","pid":85288,"foreground":{"pid":85288,"name":"node"},"argv":["pi","--approve"],"labels":{"where":"grokbot-bridge / grokbot-bridge","pi.session.file":"/tmp/bridge.jsonl"},"status":{"app":"pi","state":"done"},"turn":6}'
    exit 0
  fi
  if [ "$3" = "t99" ]; then
    echo '{"address":"t99","pid":900,"foreground":{"pid":900,"name":"zsh"},"status":null,"turn":0}'
    exit 0
  fi
fi
echo "REAL:$*"
exit 0
`,
    { mode: 0o755 },
  );
  return fakeHc;
}

function runLogger(storeDir, args, extraEnv = {}) {
  const env = { ...process.env, HERDR_CHATS_DIR: storeDir, ...extraEnv };
  if (!("HC_TERMINAL_ID" in extraEnv)) delete env.HC_TERMINAL_ID;
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env });
}

test("resolveBot and parseInboundBotMessage identify distinct bots safely", () => {
  assert.deepEqual(resolveBot(""), { address: "grokbot", name: "Grok Bot", program: "grokbot" });
  assert.deepEqual(resolveBot("HAL"), { address: "hal", name: "HAL", program: "grokbot:hal" });
  assert.deepEqual(resolveBot("Seek Deep"), { address: "seek-deep", name: "Seek Deep", program: "grokbot:seek-deep" });
  assert.deepEqual(resolveBot("https://hooks.example/SECRET"), { address: "grokbot", name: "Grok Bot", program: "grokbot" });

  assert.deepEqual(parseInboundBotMessage("[grokbot task t42] check PR"), {
    bot: { address: "grokbot", name: "Grok Bot", program: "grokbot" },
    kind: "task",
    taskId: "t42",
    body: "check PR",
  });
  assert.deepEqual(parseInboundBotMessage("[grokbot/hal task jh1] scan Berlin roles"), {
    bot: { address: "hal", name: "HAL", program: "grokbot:hal" },
    kind: "task",
    taskId: "jh1",
    body: "scan Berlin roles",
  });
  assert.deepEqual(parseInboundBotMessage("[seek-deep note s9] found 3 leads"), {
    bot: { address: "seek-deep", name: "Seek Deep", program: "grokbot:seek-deep" },
    kind: "note",
    taskId: "s9",
    body: "found 3 leads",
  });
  assert.equal(parseInboundBotMessage("[morning] fresh session; read ledger.md"), null);
  assert.equal(parseInboundBotMessage("plain human message"), null);
});

test("out (with HC_TERMINAL_ID) and in (without HC_TERMINAL_ID) resolve to one live bridge thread", () => {
  withDir((tmp) => {
    const storeDir = path.join(tmp, "store");
    const fakeHc = makeFakeHc(tmp);

    // Outbound runs inside the bridge terminal (HC_TERMINAL_ID=t1tr).
    const r1 = runLogger(
      storeDir,
      ["out", JSON.stringify({ from: "grokbot-bridge", task_id: "t42", status: "done", agent: "lead", summary: "All green" })],
      { HERDR_CHATS_REAL_HC: fakeHc, HC_TERMINAL_ID: "t1tr" },
    );
    assert.equal(r1.status, 0);

    // Inbound runs from outside Herdr (no HC_TERMINAL_ID); resolves "grokbot-bridge" -> t1tr.
    const r2 = runLogger(storeDir, ["in", "t42", "thanks, ship it"], { HERDR_CHATS_REAL_HC: fakeHc });
    assert.equal(r2.status, 0);

    const idx = readIndex(storeDir);
    assert.deepEqual(Object.keys(idx.threads), ["grokbot--t1tr"]);
    const t = idx.threads["grokbot--t1tr"];
    assert.equal(t.count, 2);
    assert.equal(t.lastFrom, "grokbot");
    assert.match(t.lastPreview, /thanks, ship it/);
    assert.equal(idx.agents.grokbot.name, "Grok Bot");
    assert.equal(idx.agents.grokbot.program, "grokbot");
    assert.equal(idx.agents.t1tr.name, "grokbot-bridge");
    assert.equal(idx.agents.t1tr.program, "pi");
    assert.equal(idx.agents.t1tr.sessionId, "/tmp/bridge.jsonl");

    const lines = fs.readFileSync(path.join(storeDir, "threads", "grokbot--t1tr.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines[0].text, "[t42] done lead: All green");
    assert.equal(lines[0].fromAddress, "t1tr");
    assert.equal(lines[0].toAddress, "grokbot");
    assert.equal(lines[1].fromAddress, "grokbot");
    assert.equal(lines[1].toAddress, "t1tr");
  });
});

test("multi-bot threads separate HAL and Seek Deep and auto-route out replies by task_id", () => {
  withDir((tmp) => {
    const storeDir = path.join(tmp, "store");
    const fakeHc = makeFakeHc(tmp);

    // HAL sends task jh1 via single tagged string.
    assert.equal(
      runLogger(storeDir, ["in", "[hal task jh1] scan Berlin FDE roles"], { HERDR_CHATS_REAL_HC: fakeHc }).status,
      0,
    );
    // Seek Deep sends task s1 via --bot flag.
    assert.equal(
      runLogger(storeDir, ["in", "--bot", "Seek Deep", "s1", "deep research on GPUI"], { HERDR_CHATS_REAL_HC: fakeHc }).status,
      0,
    );
    // Bridge replies to jh1 WITHOUT specifying to/bot -> auto-routes back to HAL thread!
    assert.equal(
      runLogger(
        storeDir,
        ["out", JSON.stringify({ from: "grokbot-bridge", task_id: "jh1", status: "done", agent: "Job Hunt", summary: "Found 5 roles" })],
        { HERDR_CHATS_REAL_HC: fakeHc, HC_TERMINAL_ID: "t1tr" },
      ).status,
      0,
    );
    // Bridge replies to s1 with explicit `to` field in JSON.
    assert.equal(
      runLogger(
        storeDir,
        ["out", JSON.stringify({ from: "grokbot-bridge", to: "Seek Deep", task_id: "s1", status: "done", agent: "Research", summary: "Notes saved" })],
        { HERDR_CHATS_REAL_HC: fakeHc, HC_TERMINAL_ID: "t1tr" },
      ).status,
      0,
    );

    const idx = readIndex(storeDir);
    assert.deepEqual(Object.keys(idx.threads).sort(), ["hal--t1tr", "seek-deep--t1tr"]);
    assert.equal(idx.threads["hal--t1tr"].count, 2);
    assert.equal(idx.threads["hal--t1tr"].lastFrom, "t1tr");
    assert.equal(idx.agents.hal.name, "HAL");
    assert.equal(idx.agents.hal.program, "grokbot:hal");

    assert.equal(idx.threads["seek-deep--t1tr"].count, 2);
    assert.equal(idx.agents["seek-deep"].name, "Seek Deep");
    assert.equal(idx.agents["seek-deep"].program, "grokbot:seek-deep");
  });
});

test("hc shim automatically logs external tagged bot sends while ignoring plain human sends", () => {
  withDir((tmp) => {
    const storeDir = path.join(tmp, "store");
    const fakeHc = makeFakeHc(tmp);
    const env = { ...process.env, HERDR_CHATS_REAL_HC: fakeHc, HERDR_CHATS_DIR: storeDir };
    delete env.HC_TERMINAL_ID;

    // Plain human / non-bot script sends still log nothing.
    assert.equal(spawnSync(shim, ["send", "grokbot-bridge", "hello from human"], { encoding: "utf8", env }).status, 0);
    assert.equal(spawnSync(shim, ["send", "grokbot-bridge", "[morning] fresh session"], { encoding: "utf8", env }).status, 0);
    assert.equal(fs.existsSync(path.join(storeDir, "index.json")), false);

    // Tagged Grok Bot & HAL sends land in their respective bridge threads.
    assert.equal(spawnSync(shim, ["send", "grokbot-bridge", "[grokbot task t42] check PR"], { encoding: "utf8", env }).status, 0);
    assert.equal(spawnSync(shim, ["send", "grokbot-bridge", "[grokbot/hal task jh2] round 2"], { encoding: "utf8", env }).status, 0);

    const idx = readIndex(storeDir);
    assert.deepEqual(Object.keys(idx.threads).sort(), ["grokbot--t1tr", "hal--t1tr"]);
    assert.equal(idx.threads["grokbot--t1tr"].lastPreview, "[t42] check PR");
    assert.equal(idx.threads["hal--t1tr"].lastPreview, "[jh2] round 2");
  });
});

test("ping payload with task works", () => {
  const ev = buildEvent(["out", JSON.stringify({ task: "ping from bridge", task_id: "p1" })], 5);
  assert.equal(ev.text, "[p1]: ping from bridge");
  assert.equal(ev.fromAddress, "grokbot-bridge");
  assert.equal(ev.toAddress, "grokbot");
});

test("malformed JSON exits 0 and writes nothing", () => {
  withDir((dir) => {
    const env = { HERDR_GROKBOT_NO_HC: "1" };
    assert.equal(runLogger(dir, ["out", "{not json"], env).status, 0);
    assert.equal(fs.existsSync(path.join(dir, "index.json")), false);
    assert.equal(fs.existsSync(path.join(dir, "threads")), false);
    assert.equal(runLogger(dir, ["bogus"], env).status, 0);
    assert.equal(runLogger(dir, ["in", "t1", "  "], env).status, 0);
    assert.equal(fs.existsSync(path.join(dir, "index.json")), false);
  });
});

test("secret-like input fields never reach the store; text is truncated", () => {
  withDir((dir) => {
    const payload = {
      task_id: "t9",
      status: "ok",
      agent: "a",
      to: "https://hooks.example/SECRETURL",
      summary: "x".repeat(5000),
      url: "https://hooks.example/SECRETURL",
      key: "SECRETKEY",
      Authorization: "Bearer SECRETTOKEN",
      headers: { Authorization: "Bearer SECRETTOKEN" },
    };
    assert.equal(runLogger(dir, ["out", JSON.stringify(payload)], { HERDR_GROKBOT_NO_HC: "1" }).status, 0);
    const file = path.join(dir, "threads", "grokbot--grokbot-bridge.jsonl");
    const raw = fs.readFileSync(file, "utf8") + fs.readFileSync(path.join(dir, "index.json"), "utf8");
    for (const s of ["SECRETURL", "SECRETKEY", "SECRETTOKEN", "Authorization", "hooks.example"]) {
      assert.equal(raw.includes(s), false, s);
    }
    const rec = JSON.parse(fs.readFileSync(file, "utf8").trim());
    assert.ok(rec.text.length <= 4000);
  });
});
