// Edge cases of model.js found by reading it against the calendar, real links and real program names.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

const MODEL = path.resolve(import.meta.dirname, "../mod/chats/model.js");

test("Today and Yesterday hold on the days the clocks change", () => {
  // Its own process: a time zone can't be changed reliably in one that has used dates.
  const script = `import { dayBounds, formatDayFast } from ${JSON.stringify(MODEL)};
    const at = (...a) => new Date(...a).getTime();
    const day = (ts, now) => formatDayFast(ts, dayBounds(now));
    console.log(JSON.stringify([
      day(at(2026, 9, 25, 23, 30), at(2026, 9, 25, 23, 40)),
      day(at(2026, 9, 25, 0, 30), at(2026, 9, 26, 12)),
      day(at(2026, 2, 28, 23, 30), at(2026, 2, 30, 12)),
    ]));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, TZ: "Europe/Berlin" } });
  assert.deepEqual(JSON.parse(r.stdout), ["Today", "Yesterday", "Mar 28"], r.stderr);
});
