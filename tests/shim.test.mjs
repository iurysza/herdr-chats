import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { appendEvent, pairIdFor, parseHcArgs, participantIdFor, readIndex } from "../lib/store.mjs";

test("parseHcArgs handles send flags, quoting, -- separator, and put", () => {
  assert.deepEqual(parseHcArgs(["send", "t14", "hello world"]), {
    kind: "message",
    target: "t14",
    text: "hello world",
    flags: { force: false, wait: false, ifStatus: null },
  });

  assert.deepEqual(
    parseHcArgs(["--json", "send", "--force", "--if", "idle", "--timeout=30", "vps/t3", "--", "-starts-with-dash"]),
    {
      kind: "message",
      target: "vps/t3",
      text: "-starts-with-dash",
      flags: { force: true, wait: false, ifStatus: "idle" },
    },
  );

  assert.deepEqual(parseHcArgs(["put", "t14", "/tmp/frame.png"]), {
    kind: "put",
    target: "t14",
    filePath: "/tmp/frame.png",
  });

  assert.equal(parseHcArgs(["send", "--help"]), null);
  assert.equal(parseHcArgs(["ls"]), null);
});

test("pairIdFor is symmetric and preserves @pid participant IDs", () => {
  assert.equal(participantIdFor("t12", 4201), "t12@4201");
  assert.equal(participantIdFor("t12", null), "t12");
  assert.equal(participantIdFor("human", 123), "human");
  assert.equal(pairIdFor("t14@9001", "t12@4201"), "t12@4201--t14@9001");
  assert.equal(pairIdFor("t12@4201", "t14@9001"), "t12@4201--t14@9001");
  assert.equal(pairIdFor("vps/t3", "t12"), "t12--vps_t3");
});

test("appendEvent isolates distinct agent instances in the same terminal address", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-chats-test-"));
  try {
    const r1 = appendEvent(dir, {
      ts: 1000,
      fromAddress: "t12",
      fromFgPid: 5001,
      fromName: "Agy Agent",
      fromProgram: "agy",
      toAddress: "t14",
      toFgPid: 6001,
      toName: "Reviewer",
      toProgram: "claude",
      kind: "message",
      text: "Check the diff",
    });
    assert.equal(r1.pairId, "t12@5001--t14@6001");

    // A new agent (PID 9999) starts in t12 and messages t14 -> separate thread!
    const r2 = appendEvent(dir, {
      ts: 2000,
      fromAddress: "t12",
      fromFgPid: 9999,
      fromName: "Pi Agent",
      fromProgram: "pi",
      toAddress: "t14",
      toFgPid: 6001,
      toName: "Reviewer",
      toProgram: "claude",
      kind: "message",
      text: "Fresh session here",
    });
    assert.equal(r2.pairId, "t12@9999--t14@6001");
    assert.notEqual(r1.pairId, r2.pairId);

    const idx = readIndex(dir);
    assert.equal(Object.keys(idx.threads).length, 2);
    assert.equal(idx.agents["t12@5001"].name, "Agy Agent");
    assert.equal(idx.agents["t12@9999"].name, "Pi Agent");
    assert.equal(idx.threads[r1.pairId].aAddress, "t12");
    assert.equal(idx.threads[r1.pairId].bAddress, "t14");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("hc shim passes through non-send commands and logs instance-scoped send on exit 0 only", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-chats-shim-"));
  try {
    const fakeBin = path.join(tmp, "fake-real");
    const storeDir = path.join(tmp, "store");
    fs.mkdirSync(fakeBin, { recursive: true });
    const fakeHc = path.join(fakeBin, "hc");
    fs.writeFileSync(
      fakeHc,
      `#!/bin/sh
if [ "$1" = "get" ]; then
  if [ "$3" = "t12" ]; then echo '{"address":"t12","pid":100,"foreground":{"pid":512,"name":"pi"},"labels":{"where":"Demo / Lead Agent"},"status":{"app":"pi"},"turn":2}'; exit 0; fi
  if [ "$3" = "t14" ]; then echo '{"address":"t14","pid":200,"foreground":{"pid":614,"name":"claude"},"labels":{"where":"Demo / Diff Reviewer"},"status":{"app":"claude-code"},"turn":1}'; exit 0; fi
  if [ "$3" = "t99" ]; then echo '{"address":"t99","pid":900,"foreground":{"pid":900,"name":"zsh"},"labels":{"where":"Demo / Shell"},"status":null,"turn":0}'; exit 0; fi
fi
if [ "$1" = "send" ] && [ "$2" = "fail" ]; then echo "not found" >&2; exit 1; fi
echo "REAL:$*"
exit 0
`,
      { mode: 0o755 },
    );

    const shim = path.resolve(import.meta.dirname, "../bin/hc");
    const env = {
      ...process.env,
      HERDR_CHATS_REAL_HC: fakeHc,
      HERDR_CHATS_DIR: storeDir,
      HC_TERMINAL_ID: "t12",
    };

    // Pass-through
    const rLs = spawnSync(shim, ["ls", "--all"], { encoding: "utf8", env });
    assert.equal(rLs.status, 0);
    assert.equal(rLs.stdout.trim(), "REAL:ls --all");
    assert.equal(fs.existsSync(path.join(storeDir, "index.json")), false);

    // Failed send does NOT log
    const rFail = spawnSync(shim, ["send", "fail", "nope"], { encoding: "utf8", env });
    assert.equal(rFail.status, 1);
    assert.equal(fs.existsSync(path.join(storeDir, "index.json")), false);

    // Direct send without HC_TERMINAL_ID (human/script) does NOT log
    const envNoTerm = { ...env };
    delete envNoTerm.HC_TERMINAL_ID;
    const rHuman = spawnSync(shim, ["send", "t14", "direct from human"], { encoding: "utf8", env: envNoTerm });
    assert.equal(rHuman.status, 0);
    assert.equal(fs.existsSync(path.join(storeDir, "index.json")), false);

    // Send from a plain interactive shell (no agent running) does NOT log
    const rShell = spawnSync(shim, ["send", "t14", "from zsh"], { encoding: "utf8", env: { ...env, HC_TERMINAL_ID: "t99" } });
    assert.equal(rShell.status, 0);
    assert.equal(fs.existsSync(path.join(storeDir, "index.json")), false);

    // Successful send logs clean tab names + @fgPid identity
    const rSend = spawnSync(shim, ["send", "t14", "Line 1\nLine 2"], { encoding: "utf8", env });
    assert.equal(rSend.status, 0);
    assert.equal(rSend.stdout.trim(), "REAL:send t14 Line 1\nLine 2");

    const idx = readIndex(storeDir);
    assert.equal(idx.threads["t12@512--t14@614"].count, 1);
    assert.equal(idx.agents["t12@512"].name, "Lead Agent");
    assert.equal(idx.agents["t14@614"].name, "Diff Reviewer");
    assert.equal(idx.agents["t14@614"].program, "claude");

    // Logging is synchronous by default: the line above was read with no wait, and a caller that kills its
    // process group on exit (agy) can't lose it. The legacy HERDR_CHATS_SYNC=1 still logs synchronously.
    const rLegacy = spawnSync(shim, ["send", "t14", "legacy sync"], { encoding: "utf8", env: { ...env, HERDR_CHATS_SYNC: "1" } });
    assert.equal(rLegacy.status, 0);
    assert.equal(readIndex(storeDir).threads["t12@512--t14@614"].count, 2);

    // A logger that fails never changes the exit code or output of hc send.
    const rBroken = spawnSync(shim, ["send", "t14", "no logger"], { encoding: "utf8", env: { ...env, HERDR_CHATS_DIR: "/dev/null/nope" } });
    assert.equal(rBroken.status, 0);
    assert.equal(rBroken.stdout.trim(), "REAL:send t14 no logger");

    // HERDR_CHATS_ASYNC=1 opts into detached logging; the send itself still succeeds at once.
    const rAsync = spawnSync(shim, ["send", "t14", "async"], { encoding: "utf8", env: { ...env, HERDR_CHATS_ASYNC: "1" } });
    assert.equal(rAsync.status, 0);
    assert.equal(rAsync.stdout.trim(), "REAL:send t14 async");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
