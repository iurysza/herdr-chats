// What the JS writers do to files another writer owns. The native logger's own cases are in native.test.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { appendEvent, withIndexLock } from "../lib/store.mjs";

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chats-lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
};

test("a lock that someone broke as stale and took is left to them", (t) => {
  const dir = tmp(t);
  const lock = path.join(dir, ".index.lock");
  withIndexLock(dir, () => {
    assert.equal(fs.existsSync(lock), true);
    fs.renameSync(lock, `${lock}.old`); // keeps the first inode in use, so the next file gets another
    fs.writeFileSync(lock, "other\n");
  });
  assert.equal(fs.readFileSync(lock, "utf8"), "other\n");
});

test("an index that exists but can't be read is kept, not replaced by an empty one", { skip: process.getuid?.() === 0 }, (t) => {
  const dir = tmp(t);
  const file = path.join(dir, "index.json");
  const send = (text) => appendEvent(dir, { fromAddress: "t1", toAddress: "t2", text });
  send("one");
  const before = fs.readFileSync(file, "utf8");
  fs.chmodSync(file, 0o000);
  assert.throws(() => send("two"), { code: "EACCES" });
  fs.chmodSync(file, 0o600);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(fs.existsSync(path.join(dir, ".index.lock")), false);
});
