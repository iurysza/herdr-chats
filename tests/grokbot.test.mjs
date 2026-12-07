import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { readIndex } from "../lib/store.mjs";
import { buildEvent } from "../bin/log-grokbot.mjs";

const script = path.resolve(import.meta.dirname, "../bin/log-grokbot.mjs");

function run(dir, args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, HERDR_CHATS_DIR: dir } });
}

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-chats-grok-"));
  try { fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("out and in events land in one grokbot thread", () => {
  withDir((dir) => {
    const r1 = run(dir, ["out", JSON.stringify({ from: "grokbot-bridge", task_id: "t42", status: "done", agent: "lead", summary: "All green" })]);
    assert.equal(r1.status, 0);
    const r2 = run(dir, ["in", "t42", "thanks, ship it"]);
    assert.equal(r2.status, 0);

    const idx = readIndex(dir);
    const ids = Object.keys(idx.threads);
    assert.deepEqual(ids, ["grokbot--grokbot-bridge"]);
    const t = idx.threads[ids[0]];
    assert.equal(t.count, 2);
    assert.equal(t.lastFrom, "grokbot");
    assert.match(t.lastPreview, /thanks, ship it/);
    assert.equal(idx.agents.grokbot.name, "Grok Bot");
    assert.equal(idx.agents["grokbot-bridge"].program, "pi");

    const lines = fs.readFileSync(path.join(dir, "threads", `${ids[0]}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines[0].text, "[t42] done lead: All green");
    assert.equal(lines[0].fromAddress, "grokbot-bridge");
    assert.equal(lines[1].fromAddress, "grokbot");
  });
});

test("ping payload with task works", () => {
  const ev = buildEvent(["out", JSON.stringify({ task: "ping from bridge", task_id: "p1" })], 5);
  assert.equal(ev.text, "[p1]: ping from bridge");
  assert.equal(ev.fromAddress, "grokbot-bridge");
});

test("malformed JSON exits 0 and writes nothing", () => {
  withDir((dir) => {
    const r = run(dir, ["out", "{not json"]);
    assert.equal(r.status, 0);
    assert.equal(fs.existsSync(path.join(dir, "index.json")), false);
    assert.equal(fs.existsSync(path.join(dir, "threads")), false);
    assert.equal(run(dir, ["bogus"]).status, 0);
    assert.equal(run(dir, ["in", "t1", "  "]).status, 0);
    assert.equal(fs.existsSync(path.join(dir, "index.json")), false);
  });
});

test("secret-like input fields never reach the store; text is truncated", () => {
  withDir((dir) => {
    const payload = {
      task_id: "t9",
      status: "ok",
      agent: "a",
      summary: "x".repeat(5000),
      url: "https://hooks.example/SECRETURL",
      key: "SECRETKEY",
      Authorization: "Bearer SECRETTOKEN",
      headers: { Authorization: "Bearer SECRETTOKEN" },
    };
    assert.equal(run(dir, ["out", JSON.stringify(payload)]).status, 0);
    const file = path.join(dir, "threads", "grokbot--grokbot-bridge.jsonl");
    const raw = fs.readFileSync(file, "utf8") + fs.readFileSync(path.join(dir, "index.json"), "utf8");
    for (const s of ["SECRETURL", "SECRETKEY", "SECRETTOKEN", "Authorization", "hooks.example"]) assert.equal(raw.includes(s), false, s);
    const rec = JSON.parse(fs.readFileSync(file, "utf8").trim());
    assert.ok(rec.text.length <= 4000);
  });
});
