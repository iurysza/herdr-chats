#!/usr/bin/env node
// Wall time of one logged `hc send` through bin/hc: JS logger against native logger.
//
//   node scripts/bench-logger.mjs [runs]     default: 9
//
// A fake `hc` answers at once, and the store is a temporary copy of ~/.local/state/herdr-chats.
// "bare" is the shim with logging off. Runs are interleaved. BENCH_PATH sets the PATH of the sends: it
// decides which `bun` the JS logger gets, and mise puts its real one first for this script's children.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const runs = Number(process.argv[2]) || 9;
const shim = path.resolve(import.meta.dirname, "../bin/hc");

if (!fs.existsSync(path.resolve(import.meta.dirname, "../bin/log-hc"))) throw new Error("run scripts/build-blood.sh first");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "chats-bench-"));
const hc = path.join(work, "hc");

fs.writeFileSync(hc, `#!/bin/sh
[ "$1" = get ] && echo "{\\"address\\":\\"$3\\",\\"pid\\":1,\\"foreground\\":{\\"pid\\":2,\\"name\\":\\"pi\\"},\\"status\\":{\\"app\\":\\"pi\\"},\\"turn\\":1}"
exit 0
`, { mode: 0o755 });

const live = path.join(os.homedir(), ".local/state/herdr-chats");
const kinds = { bare: { HERDR_CHATS_DISABLE: "1" }, js: { HERDR_CHATS_LOGGER: "js" }, native: {} };
const times = { bare: [], js: [], native: [] };

for (const kind of Object.keys(kinds)) {
  if (fs.existsSync(live)) fs.cpSync(live, path.join(work, kind), { recursive: true });
}

for (let i = 0; i <= runs; i++) {
  for (const [kind, extra] of Object.entries(kinds)) {
    const env = { ...process.env, PATH: process.env.BENCH_PATH || process.env.PATH, HERDR_CHATS_DISABLE: "0", HERDR_CHATS_LOGGER: "", HERDR_CHATS_DIR: path.join(work, kind), HERDR_CHATS_REAL_HC: hc, HC_TERMINAL_ID: "tbench1", ...extra };
    const start = process.hrtime.bigint();
    const r = spawnSync(shim, ["send", "tbench2", `run ${i}`], { env });
    const ms = Number(process.hrtime.bigint() - start) / 1e6;

    if (r.status !== 0) throw new Error(`${kind} failed: ${r.stderr}`);

    if (i > 0) times[kind].push(ms); // the first run warms the disk cache
  }
}

for (const kind of ["js", "native"]) {
  const idx = JSON.parse(fs.readFileSync(path.join(work, kind, "index.json"), "utf8"));

  if (idx.threads["tbench1@2--tbench2@2"]?.count !== runs + 1) throw new Error(`${kind} did not log every run`);
}

for (const [kind, ms] of Object.entries(times)) {
  ms.sort((a, b) => a - b);
  console.log(`${kind.padEnd(7)} median ${ms[ms.length >> 1].toFixed(1)} ms   min ${ms[0].toFixed(1)}   max ${ms.at(-1).toFixed(1)}`);
}

fs.rmSync(work, { recursive: true, force: true });
