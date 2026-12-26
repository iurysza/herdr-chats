// Every text size and corner Chats draws is a named step of ui/tokens.js, never a number of its own.
// Reads the sources, as a size off the scale draws without an error. ui/ is checked in herdr-inbox.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

/** Calls that size text or a corner with a digit in them, as `line: call`. Comments don't count. */
function literals(src) {
  return src.split("\n").flatMap((line, i) => [...line.replace(/(^|\s)\/\/.*$/, "").matchAll(/\.(?:text_size|rounded(?:_[a-z]+)?)\([^)]*\d[^)]*\)|\b(?:size|radius|textSize)\s*[:=]\s*\d+\.\d+/g)]
    .map(([hit]) => `${i + 1}: ${hit}`));
}
assert.deepEqual(literals("a.text_size(TEXT.body).rounded(5)\n// b.rounded(7)\nc.text_size(on ? 12 : TEXT.label).rounded_full()\nf({ size: 11.5 })"),
  ["1: .rounded(5)", "3: .text_size(on ? 12 : TEXT.label)", "4: size: 11.5"]);

const found = fs.readdirSync(__dirname).filter((f) => f.endsWith(".js"))
  .flatMap((f) => literals(fs.readFileSync(path.join(__dirname, f), "utf8")).map((hit) => `${f}:${hit}`));
assert.deepEqual(found, [], `take a step of ui/tokens.js:\n${found.join("\n")}`);
console.log("check-scale: every text size and corner is a named step");
