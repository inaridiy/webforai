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
      ISC; 57 once the `@types/*` inlined into the declarations were added, see below). `dependencies` removed; the 14 former runtime dependencies are dev dependencies.
      `defineSelectorAdapter` moved to `adapters/define-selector-adapter.ts`, the only module
      importing `hast-util-select`. Repo typecheck, build and the 1,270 tests pass.
- [x] 2026-12-01 `defineSelectorAdapter` gets an ESM chunk of its own and the package declares
      `"sideEffects": false`: an esbuild consumer importing only `htmlToMarkdown` from `webforai`
      no longer carries `hast-util-select` (it did, inside `dist/index.js`).
- [x] 2026-12-01 Tarball (`pnpm pack`, clean folder outside the repository, npm 11.12):
      1.12 MB packed, 3.44 MB unpacked, 52 files (5.2.0: 580 KB, 1.54 MB, 265 files).
      `npm i ./webforai-*.tgz` adds 1 package, `node_modules` 3.5 MB (5.2.0: 102 packages,
      15 MB). ESM `import` and CJS `require` of `webforai`, `webforai/lite`,
      `webforai/loaders/fetch`, `webforai/loaders/geometry` and `webforai/platform` work;
      `htmlToMarkdown` (headings, links, GFM table, fenced code, MathML as LaTeX),
      `htmlToMarkdownWithMetadata`, `htmlToMdast`, `mdastToMarkdown`, `presetExtractors("agent")`
      and `loadHtml` on example.com produce the expected Markdown. `tsc --strict` with
      `skipLibCheck: false`, no `@types/*`, on `.ts`, `.mts` and `.cts` consumers importing every
      portable subpath and `webforai/types`: 0 errors under `bundler`, `node16` and `nodenext`
      (5.2.0 fails `node16` with TS1479 on `mdast-util-to-markdown`). Without the DOM lib both
      versions need `AbortSignal` from somewhere (`@types/node` or `lib.dom`).
- [x] 2026-12-01 Sizes, same harness for both versions (5.2.0 installed from npm). Browser, esbuild
      0.19 `--platform=browser --minify`: `htmlToMarkdown` from `webforai` 881 KB / 369 KB gzip →
      646 / 311; from `webforai/lite` 664 / 216 → 429 / 160; with `defineSelectorAdapter` too
      690 / 321; `createPlatformClient` 4 / 2 and `loadHtml` 1 / 1 (unchanged). Worker with
      `loaders/fetch`, wrangler 4.120 `deploy --dry-run`: `--minify` 925 / 385 KiB → 649 / 311,
      lite 713 / 238 → 437 / 164; defaults 1,558 / 462 → 980 / 355, lite 1,341 / 314 → 764 / 208.
- [x] 2026-12-01 Speed, interleaved over the 60 corpus captures (6 rounds, first discarded,
      per-capture median, built `dist` of each): 5.2.0 from npm 3.96 s, `main` with the lockfile
      3.86 s, this branch 2.73 s (−29%); lite 3.07 / 2.97 / 1.87 s. Corpus Markdown (reader,
      agent, lite and MDAST JSON) of the packed ESM and CJS builds: 240/240 byte-identical with
      `main`.
- [x] 2026-12-01 `gold:eval --sets=wceb,wcxb-dev,webmainbench` found a parser difference: three
      WCXB dev pages lost almost everything (F1 0.8 → 0.0) because htmlparser2 reads
      `<![CDATA[` up to `]]>` in HTML content (the spec: a bogus comment up to the first `>`), and
      three WebMainBench pages kept `textarea` text undecoded (htmlparser2 decodes entities only in
      `title`; the spec treats `textarea` the same). Fixed in the vendored tokenizer and parser,
      marked "webforai", with parse5 comparison tests. Rerun at `2e58aed`, paired with `main`'s
      built `dist` on the same sets (`main` and the 5.2 release run score every page identically):
      WCEB 0.8968 (main 0.8966; 63 pages differ), WCXB dev 0.8525 (0.8518; 12), WebMainBench
      0.8607 (0.8607; 11); all pages +0.000 [−0.000, +0.000]; recall under 0.5: WCEB 6.37%
      (6.40%), WCXB dev 6.41% (6.48%), WebMainBench 5.01% (5.01%); no crashes. The largest
      remaining drop is one CleanEval page (−0.28, see the decision log).
- [x] 2026-12-01 `wcxb-test`, once, after every source change (`2e58aed`): F1 0.878 against the
      5.2 release run's 0.879, −0.001 [−0.004, +0.002]; 3 of 511 pages differ (2 down, 1 up);
      recall under 0.5 4.7% (4.5%); no crashes. Not inspected page by page; nothing was changed
      after it until the audit remediation below, which changed the parser (335 of 13,291 public
      dev-set trees, 15 dev-set scores): this holdout number predates it and was not rerun.
- [x] 2026-12-01 `bench:compare --no-summary` at `2e58aed` (load ≈ 1.2; the committed summary
      is left at the 5.2 release run): checks 75/75 (89/89 with the excluded ones), code 737/750,
      tables 24/64, nav leak 4 captures, boilerplate 0, empty 2, all as in 5.2; corpus time
      3.17 s (5.2 release run 4.37 s) against 11.19 s for Readability + Turndown and 12.14 s for
      Defuddle.
- [x] 2026-12-01 Docs: `docs/specs/packages.md` revision note, embedding page (install footprint,
      self-contained declarations, runtimes, bundle sizes), installation page, docs home,
      READMEs; changeset `zero-runtime-dependencies` (minor), with the cherry-picked patch
      changeset folded in.
- [x] 2026-12-01 Review follow-ups: THIRD_PARTY_NOTICES.md also covers the packages whose types
      `rollup-plugin-dts` inlines (`@types/hast`, `@types/mdast`, `@types/unist`; collected from
      the declaration bundle's module ids and checked like the code bundles), and its htmlparser2
      section lists the marked modifications; `package.cjs.json` removed (the build writes the
      marker); the deep-nesting bound is checked on the best of three runs. Verified from the
      tarball repacked at this point: an esbuild consumer bundle (`--platform=browser --minify`)
      of `htmlToMarkdown`, `htmlToMdast` and `presetExtractors` from `webforai`, and of
      `webforai/lite`, run over the corpus: 240/240 byte-identical with `main`, as is the packed
      CommonJS build; no `process` in any portable output, `Buffer` only in `entities`' guarded
      fallback for runtimes without `atob`. A consumer typed with its own `@types/hast` 3 and
      `@types/mdast` 4 passes its trees in and assigns `htmlToMdast`'s result to its `mdast`
      types with 0 errors (`skipLibCheck: false`); `bundler`, `node16` and `nodenext` still 0.
      Platform and evals typecheck against the new declarations. Speed after the parser fix,
      same method: 5.2.0 from npm 4.07 s, this branch 2.85 s (−30%); lite 3.16 / 1.96 s.
- [x] 2026-12-01 Final `format:fix`, `lint:fix`, `typecheck`, `build`, platform and site builds,
      `test --run` (82 files, 1,273 tests) pass; the tarball repacked from the final commit gives
      the same install, smoke, `tsc` and size results as above. Verification folders removed.
- [x] 2026-12-01 Audit remediation (security and parser review of `eb5befa`), one commit per
      finding, each re-checked against a dump of `eb5befa`'s corpus Markdown (reader, agent, lite,
      no extractor, MDAST JSON: 300 outputs).
  - Gate 1, prototype keys (`9643aaa`): `<constructor>` threw in the tree builder (`CLOSES` and
    `TABLE_CONTEXT_FOR` were plain objects indexed by tag name), as did `<math><constructor>`
    (the vendored converter registry) and HAST with a `constructor` property under `<math>`
    (`property-information`'s `find` returns nothing for it). Tables keyed by tag names are
    `Map`s, the vendored parser's attribute bag has no prototype, the MathML converter reads its
    registry and character tables through `ownLookup`. A fuzz of every `Object.prototype` name as
    tag, attribute, entity, MathML text and attribute value, in reader, agent, lite and
    no-extractor modes and as direct HAST, went from 20 distinct crashes to 0; the tests keep it.
  - Gate 2, quadratic parsing (`37ceff8`, `b8b59ac`): the vendored `Parser` shifted its whole
    stack on every tag (`unshift`/`shift`); it now pushes and pops at the end, counts open
    elements by name (an end tag nothing matches is ignored without a search), and lets the tree
    builder take elements off it. The tree builder searches only the elements open in the tree
    (at most 256) with counters for open forms and tables, and the elements it closes early, and
    the start tags the spec ignores, leave htmlparser2's stack, so their end tags close nothing
    (as in parse5) instead of closing whatever was opened after them. Two exceptions keep their
    entries: a form inside a form (its end tag must not close the outer form and everything in
    it, which made the Amazon capture diverge), and the elements a link or `nobr` start tag
    closes (the adoption agency keeps the block ones open in the spec; without the entries their
    end tags closed an outer `div`). Against parse5 over the 13,291 WCEB, WCXB dev and
    WebMainBench pages: 335 trees change, 293 closer and 33 further, summed node difference
    192,347 → 131,555; the corpus Markdown is unchanged. Parser alone at n = 50,000 (best of
    three): `<dl>`+`<dd><p>a` 91 ms, `<body>`×n+`<p>a`×n 35 ms, `<h1><h2>` 61 ms, `<noscript>`
    10 ms, `<svg>` 11 ms, `<math><mrow>` 21 ms, plus `<svg>`×n then `</svg>`×n 15 ms, stray
    `</zz>` after closed `dd`s 31 ms or under 25,000 open `span`s 6 ms (1.3 s before the name
    count), nested forms 18 ms.
  - Gate 3, stalls on small inputs (`d89ce4b`, `45e04f9`): code language guessing had patterns
    that backtracked over a line or a run of blank lines from every start (`<pre>` with 100,000
    blank lines: about a minute). Each is now a linear pattern or counter with the same counts
    (200,000 random strings over alphabets built to hit every rewritten feature: 0 differences
    in counts or guesses), and the guess reads the first 8 KB of a block (no corpus output
    changes). Empty inline runs (`<b></b>`×4,000: 20 s) were not the tags: `rehype-minify-
    whitespace`'s `collapsableAfter` scanned forward from every sibling that decides nothing
    about whitespace, so custom elements, labels, nested spans stalled the same way and a tag
    list stripped before minification could not close it. A pnpm patch (`patches/`) computes
    the boundaries in one pass from the end, memoised inside nodes, with set lookups instead of
    `isElement(node, list)`; output unchanged, every HTML element name ×{empty, whitespace,
    wrapped in a span}×4,000 under 300 ms in lite and no-extractor modes. Published 5.2.0
    (`rehype-minify-whitespace` 6.0.2, `hast-util-minify-whitespace`) takes 229 s on
    `<b></b>`×10,000. The `<h1><h2>` payload was then dominated by `unist-util-visit` 5.0.0's
    `indexOf` per node inside `hast-util-to-mdast`; pinned to 5.2.0 (with
    `unist-util-visit-parents` 6.1.0) by `pnpm.overrides`, which only passes the index: 6.6 s →
    1.3 s. End to end in `webforai/lite`, this branch against 5.2.0 from npm, same machine:
    `<dl>` 1.8 s (4.4), `<body>` 1.0 s (2.4), `<h1><h2>` 1.3 s (3.0), `<noscript>`, `<svg>`,
    `<math>` under 100 ms (58–274 ms), `<b></b>`×10,000 and `<a href>`×10,000 0.1 s (229 s). The
    first three are 50,000-block pages for the extractor and the Markdown stages, so the test
    bounds the parser at 500 ms and the conversion at 4 s per payload.
  - M2, tokenizer (`8b38105`): `--!>` ends a comment (an unclosed `<!-- … --!>` swallowed the
    page), `</script>` after `<!-- <script>` stays script text (the double-escaped state, read
    incrementally so a script is scanned once), and U+0000 is dropped from HTML text and becomes
    U+FFFD in raw text and RCDATA elements, SVG and MathML content, names, attribute values and
    comments, matching parse5 in every context tested; 5.2.0 also dropped it from body, `pre` and
    `code` text.
  - M1 and minor (`185109a`): the changeset's license summary (MIT, ISC or BSD-2-Clause:
    `entities` and `nth-check` are BSD-2-Clause, so the "54 packages, all MIT or ISC" above was
    wrong too), the package description, the parser's header (it does foster-parent; `iframe`,
    `noembed`, `noframes` and `plaintext` are not raw text to it), `IDENT` spelled with escapes,
    a patch changeset for the stalls. The Amazon adapter's selectors were already compiled once
    per distinct source (`compileCached`) and all compile in `selector.test.ts`; left as is.
  - Follow-ups (`3f07009`, `f386685`): `stripScriptBodies` (applied to documents over 2 MB)
    had its own script and comment scanner; it now ends a script where the tokenizer does (past
    `</script>` inside `<!-- <script>`) and a comment at `--!>` too. A fuzz of it against the
    tokenizer (300,000 strings of script, comment and style tokens, script and style text
    ignored) found `<script/>` read as markup by the tokenizer itself: HTML ignores the
    self-closing flag, so `<script src="a.js"/>` starts raw text, as do `<style/>`,
    `<textarea/>`, `<title/>`, `<xmp/>` (still closed in SVG and MathML); fixed, matching parse5.
    What remains of that fuzz is end tags with attributes and similar soup, older than this
    work and reached only past 2 MB. A tag-soup fuzz of the new stack bookkeeping (300,000
    strings of start, end and self-closing tags over forms, tables, links, `nobr`, `image`,
    `svg`, `math`, wrappers, lists, headings, with the stack alignment asserted) found no parser
    failure but one crash downstream, older than the remediation: with the lockfile's
    `hast-util-to-mdast` an empty `<i>` becomes an empty emphasis, the MDAST filter's cascade
    removes the root and `htmlToMarkdown` threw (5.2.0 from npm, with a newer converter, gives
    `""`); an empty root now stands in. 0 failures after. The prototype-key fuzz also checks the
    outputs for leaked `Object.prototype` values (`native code`, `[object`): none. Checked against
    5.2.0 from npm: an empty `<q>` gives `""` in both, `a<b> </b>b` gives `a b` in both, and
    5.2.0's Markdown drops U+0000 from body, `pre` and `code` text as this branch now does.
    Thresholds: `<b></b>`×10,000 and `<a href>`×10,000 take 31–38 ms warm (best of three) in
    lite, reader and no-extractor modes (the audit's target was 50 ms), nested empty spans 61–90
    ms; the test bounds them at 150 ms for loaded CI machines. The 4 s per-payload bound on the
    n = 50,000 conversions is a single cold run with about 2× headroom here and may need raising
    on slow CI. The changeset and the embedding page carry the sizes measured below.
  - Verification at the final source (`f386685`; the commit recording this changes only docs):
    `format:fix`, `lint:fix`, `typecheck`, `build`, platform and site builds, `test --run` (84
    files, 1,302 tests) pass; corpus outputs 300/300 identical with `eb5befa`'s, from `dist` and
    from the packed ESM and CommonJS builds. Tarball 1.13 MB packed (1,129,143 B), 3.48 MB
    unpacked, 52 files; `npm i` adds 1 package, `node_modules` 3.48 MB; ESM and CJS imports of
    every portable subpath work; `tsc --strict`, `skipLibCheck: false`, no `@types/*`,
    `.ts`/`.mts`/`.cts`: 0 errors under `bundler`, `node16` and `nodenext`. Browser (esbuild 0.19,
    `--minify`, gzip default level): `htmlToMarkdown` from `webforai` 651 KB / 313 KB, from
    `webforai/lite` 435 / 162, with `defineSelectorAdapter` 695 / 324, `createPlatformClient`
    4.2 / 1.9, `loadHtml` 1.0 / 0.6. Worker with `loaders/fetch` (wrangler 4.120 `deploy
    --dry-run`): `--minify` 654 / 313 KiB, lite 443 / 165; defaults 992 / 358, lite 775 / 210.
    `gold:eval --sets=wceb,wcxb-dev,webmainbench` (not `wcxb-test`), run `zd1201c` at `185109a`
    and `zd1201d` at `f386685`, identical on every page: WCEB 0.8968, WCXB dev 0.8525,
    WebMainBench 0.8607, the same means as at `2e58aed` (paired −0.000 [−0.000, −0.000]; against
    `main` +0.000 [−0.000, +0.000]); 15 pages differ from `2e58aed` (3 up, 12 down, −0.17 F1
    summed, largest drop WCXB dev 0709 −0.063), 12 of them now scoring exactly as `main`
    (parse5), 0709 among them, whose tree is now parse5's; recall under 0.5 6.37% / 6.41% /
    5.01% as before; 0 crashes on 13,291 pages. `bench:compare --no-summary` at `185109a` (load
    6.7–8.9; the corpus Markdown has not changed since): checks 75/75 (89/89), code 737/750,
    tables 24/64, nav leak 4, boilerplate 0, empty 2, all as before; corpus time 2.85 s. Speed,
    same method as above: 5.2.0 from npm 4.06 s, this branch 2.49 s (−39%); lite 3.18 / 1.60 s.

## Decision log

- 2026-12-01 Empty-inline stalls fixed in `rehype-minify-whitespace` (a pnpm patch, listed in
  THIRD_PARTY_NOTICES.md's hand-written part) rather than by stripping empty inline elements
  before conversion, as the audit suggested: the quadratic scan is over any sibling that decides
  nothing about whitespace (custom elements, `label`, nested `span`, comments), so a tag list
  leaves the hole open, and stripping changes output (`a<b> </b>b` loses its space, an empty
  `<q>` its quotes). The patch keeps every boundary the scan found, so the Markdown is unchanged.
- 2026-12-01 `unist-util-visit` and `unist-util-visit-parents` pinned up by `pnpm.overrides`
  although the earlier entries keep the lockfile's versions for parity: the newer versions only
  pass the index the old one searched for, the corpus Markdown is unchanged, and published 5.2.0
  installs already resolve them.
- 2026-12-01 htmlparser2's stack now holds what the spec's stack would (plus tags past the depth
  limit) instead of every tag it saw: start tags the spec ignores and elements the tree closed
  early leave it, so their end tags close nothing. Kept: nested forms and the elements a link or
  `nobr` start tag closes, where removing the entries let end tags close outer elements (net
  worse against parse5 on the captures that have them). The remaining cases where this builder
  and parse5 differ are mostly the adoption agency (see below): of the 30 evaluation pages whose
  tree moved away from parse5, the four largest are CleanEval pages (misnested `font` and
  `center` in the one inspected).
- 2026-12-01 The audit's end-to-end target (< 1.5 s for the six n = 50,000 payloads together) is
  not what the test asserts: past the parser they are 50,000-block pages, and the extractor and
  Markdown stages cost 1–1.8 s each on the first three, as they would on any page that large
  (5.2.0: 2.4–4.4 s). The parser bound (500 ms each; measured 10–91 ms) and a 4 s per-payload
  conversion bound guard the regressions.

- 2026-12-01 Not reproduced, left for later: the adoption agency's handling of a formatting
  element left open across a block (`<b><p>Name: </b>…</p>`). parse5 moves the paragraph out of
  the `<b>` and reopens the `<b>` inside it; this parser keeps the paragraph inside. One
  CleanEval page loses 0.28 F1 to it. Doing it properly needs the vendored parser's open-element
  stack to follow the tree's (htmlparser2 would otherwise still hold the `<b>` open), so it is a
  change of its own, measured on the public sets before `wcxb-test`.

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
