# anti-slop vendored provenance

- **Installed path:** `tools/oxlint/anti-slop/`
- **Entry point:** `tools/oxlint/anti-slop/index.ts`
- **Source:** Copied via the `install-anti-slop` skill's `scripts/install.mjs` from its bundled `assets/anti-slop` snapshot.
- **Source commit:** Unknown (not embedded in the skill's bundled snapshot).
- **Installed dependencies:** `oxlint@1.100.0`, `@oxlint/plugins@1.100.0` (exact devDependencies).
- **Enabled rules in `.oxlintrc.json`:** JS-applicable subset (`oxc/no-accumulating-spread`, `anti-slop/no-array-filter-map`, `anti-slop/no-reduce-accumulator-copy`, `anti-slop/no-conditional-empty-object-spread`, `anti-slop/require-readable-spacing`) plus `max-lines` (`max: 800`, `skipBlankLines: true`, `skipComments: true`). TypeScript-only rules and the Effect plugin are intentionally not enabled in this plain-JS repository.
