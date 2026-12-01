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
- [ ] Amazon adapter and remaining built-in selectors on the internal engine; parity tests over
      every built-in selector string; deep-nesting test.
- [ ] Bundled build, self-contained declarations, zero `dependencies`, notices.
- [ ] Tarball verification, sizes, speed, `bench:compare`, `gold:eval`.
- [ ] Docs, changeset, final checks.

## Decision log

- 2026-12-01 Baseline is `main`'s source with the workspace lockfile, not the published 5.2.0
  tarball. A fresh `npm i webforai@5.2.0` resolves newer `mdast-util-to-markdown` (2.2.5 against
  the lockfile's 2.1.0), `hast-util-to-mdast` (10.1.4 against 10.1.0) and others inside the
  declared ranges, and those already change the Markdown of 23 of the 60 corpus captures (escaping of `_`
  in link text, trailing spaces in `alt`). The public evaluation numbers were measured with the
  lockfile versions. Bundling pins whatever the lockfile holds at build time; a later dependency
  fix now needs a webforai release (and a lockfile update) to reach users.
