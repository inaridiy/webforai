# webforai with zero runtime dependencies (5.3 preparation)

`npm i webforai@5.2.0` installs 14 direct and about 100 transitive packages (15 MB in
`node_modules`), because `build.ts` leaves every package import external, and the published
declarations import types from `hast`, `mdast`, `mdast-util-to-markdown` and `hast-util-to-mdast`.
This plan makes `webforai` a package with no runtime dependencies, for easier embedding: the
library code it needs is bundled into `dist/`, the declarations are self-contained, and the HTML
parser, MathML converter and built-in selectors move to smaller, faster in-tree implementations
first prototyped on the `exp/htmlparser2` branch.

Rules this follows: `docs/specs/packages.md` (embeddable library, optional peers only, no Node
built-ins outside Node-only loaders).

## Scope

1. Port from `exp/htmlparser2` onto 5.2.0 (`main` at `24b7cf4`):
   - one selector pass in site adapters, cached attribute names (`664fc58`);
   - HTML parsing on vendored htmlparser2 `Parser`/`Tokenizer` with the HTML spec's tree
     construction rules, tested against parse5 (`4b5330f`, `5c78fa8`, `ad67e31`);
   - MathML to LaTeX straight from HAST with vendored mathml-to-latex converters (`e7ce904`);
   - an internal CSS selector engine for built-in adapters and handlers (`f0d058f`).
   The packed-model commits of that branch are already in 5.2.0 and are not ported again.
2. Bring 5.2.0's newer code onto the internal selector engine (the Amazon adapter, declarative
   adapters added in 5.2) with parity tests against `hast-util-select`; a deep-nesting test.
3. Build: bundle every public entry point (ESM with shared chunks, CJS), keep only the optional
   browser-driver peers external, emit self-contained declarations, check `lite` isolation and
   the absence of `node:` imports automatically.
4. Move every former runtime dependency to `devDependencies`; update `THIRD_PARTY_NOTICES.md`
   for everything bundled or vendored.
5. Verify from a packed tarball in a clean directory (ESM, CJS, `tsc --strict` with
   `skipLibCheck: false` under `bundler` and `node16` resolution), measure install, bundle and
   Worker sizes, speed, `bench:compare` and `gold:eval` against 5.2.0.
6. Docs and a `minor` changeset.

## Progress

- [x] 2026-12-01 Branch `feat/zero-dep-5-3` from `main` (`24b7cf4`); `exp/htmlparser2` commits
      `664fc58`, `4b5330f`, `5c78fa8`, `ad67e31`, `e7ce904`, `f0d058f` cherry-picked. Conflicts:
      5.2's `html-to-*-core.ts` split (kept 5.2's files, dropped the `fragment` option at their
      `parseHtml` calls), React streaming instructions in `isReadScript` (kept), `dropNested` in
      `tryContentSelector` (kept, now around the pluggable selector function). Library tests:
      449 passed. Corpus (60 captures; reader, agent, lite Markdown and the MDAST JSON):
      240/240 byte-identical with `main`'s source.
- [x] 2026-12-01 Amazon adapter (new in 5.2) on the internal engine; its selectors gathered in
      one table. Audit of 5.2's other additions: the declarative adapters (MDN, Discourse,
      ChatGPT, Claude, Bluesky, Mastodon, Starlight, Nextra, Mintlify, Fumadocs, …) already went
      through `defineBuiltinSelectorAdapter`; the YouTube adapter, `structured-embeds.ts`,
      `v4-signals.ts` and the normalizers run no CSS selectors. No engine extension was needed:
      every built-in selector uses type, `#id`, `.class`, `[attr]`, `=`, `^=`, `*=` and the
      descendant and child combinators. `selector.test.ts` reads every selector from the modules
      that run it (190 distinct lists), generates markup that matches each one and a near miss,
      and compares with `hast-util-select` (220 tests). One-off sweep over the 60 corpus
      captures: 11,400 checks, 0 mismatches. Deep-nesting tests: 600, 1,000 and 2,000 levels of
      `div`, unclosed `div`+`p`, nested `dl`/`dd` and `ul`/`li`, unclosed `blockquote` and `em`,
      and a mix including tables, each under 100 ms in reader, agent, lite and no-extractor modes
      after a warm-up (the existing cap of 256 levels in the parser holds); a thousand unclosed
      `<p>` and `<dd>` keep every item. Corpus still 240/240 byte-identical with `main`.
- [x] 2026-12-01 `build.ts` rewritten: esbuild bundles the eight public entry points (ESM with
      shared chunks in `dist/chunks/`, CJS self-contained in `dist/cjs/`), only the three optional
      peers external; tsc emits declarations to a staging folder and `rollup-plugin-dts` bundles
      them per entry point with the hast, mdast and `mdast-util-to-markdown` types inlined, once
      as ESM (`dist/types/`) and once as CommonJS (`dist/cjs/types/`), matched by `exports`
      conditions. The build fails when an entry point is missing, a portable entry point
      (`index`, `lite`, `platform`, `loaders/fetch`, `loaders/geometry`) reaches an external
      import or a `node:` built-in, `lite` reaches the sequence or role model weights or
      `hast-util-select` (checked on the metafile's reachable outputs, with a non-vacuity check
      on the full entry), a declaration imports anything but its own chunks and the peers or
      augments a module, a bundled package is not MIT/ISC/BSD/Apache, or THIRD_PARTY_NOTICES.md
      is not what `build:notices` generates from the bundled packages (54 packages, all MIT or
      ISC). `dependencies` removed; the 14 former runtime dependencies are dev dependencies.
      `defineSelectorAdapter` moved to `adapters/define-selector-adapter.ts`, the only module
      importing `hast-util-select`. Repo typecheck, build and the 1,270 tests pass.
- [ ] Tarball verification, sizes, speed, `bench:compare`, `gold:eval`.
- [ ] Docs, changeset, final checks.

## Decision log

- 2026-12-01 `platform: "neutral"` with `mainFields: ["module", "main"]`: no `browser` or `node`
  export condition. `decode-named-character-reference`'s `browser` build decodes entities through
  `document`, which Workers do not have; the default build carries its own table.
- 2026-12-01 Declarations: `rollup-plugin-dts` (pinned at 6.1.1 with the workspace's existing
  `rollup` 4.18.1; 6.5 pulls Babel 8, which needs Node 22.18+) over hand-copying `@types/*`,
  because the public options type extends `mdast-util-to-markdown`'s `Options`, whose types span
  many files. Consequence: hast and mdast types are webforai's own copies, so a consumer's
  `declare module "mdast"` augmentation does not reach them; structurally they are the same
  types, so trees from the consumer's own hast/mdast typings are accepted as before.
- 2026-12-01 Separate declarations for `require` (`dist/cjs/types`, CommonJS by
  `dist/cjs/package.json`) rather than 5.2's single CommonJS-marked `dist/types`, so that under
  `node16` each condition's declarations have the format of the code it loads.
- 2026-12-01 ES module semantics made `hast-util-select` part of `lite` as long as the shared
  `adapters/registry.ts` imported it for `defineSelectorAdapter`; the public helper now lives in
  its own module, exported from the root entry only. `removeAll` and `selectFirst` were never
  exported from the package root and stay internal. `hast-util-select` brings a second
  `property-information` (6.5.0 beside 7.2.0), only on that path.
- 2026-12-01 CJS bundles are self-contained per entry point (esbuild cannot split CJS): the
  library code is in both `dist/cjs/index.js` and `dist/cjs/lite.js`.

- 2026-12-01 Flat runs of unclosed `<p>` or `<dd>` (one block each, no nesting) cost about 80 ms
  per 600 blocks in reader mode, almost all of it the sequence model scoring each block; that is
  ordinary page size cost, not a nesting problem, so the 100 ms bound applies to nesting only.

- 2026-12-01 Baseline is `main`'s source with the workspace lockfile, not the published 5.2.0
  tarball. A fresh `npm i webforai@5.2.0` resolves newer `mdast-util-to-markdown` (2.2.5 against
  the lockfile's 2.1.0), `hast-util-to-mdast` (10.1.4 against 10.1.0) and others inside the
  declared ranges, and those already change the Markdown of 23 of the 60 corpus captures (escaping of `_`
  in link text, trailing spaces in `alt`). The public evaluation numbers were measured with the
  lockfile versions. Bundling pins whatever the lockfile holds at build time; a later dependency
  fix now needs a webforai release (and a lockfile update) to reach users.
