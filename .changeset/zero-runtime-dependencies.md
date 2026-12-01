---
"webforai": minor
---

No runtime dependencies: `npm i webforai` now installs one package (3.5 MB) instead of about 100
(15 MB). The syntax-tree utilities webforai is built on are bundled into `dist/` (ESM with
shared chunks, and CommonJS), so nothing is resolved at install time, and the TypeScript
declarations are self-contained: they include the hast, mdast and `mdast-util-to-markdown` types
they use, type-check with `skipLibCheck: false` and no `@types/*` installed, and now also under
`"moduleResolution": "node16"` for both `import` and `require`.

Faster and smaller, with the same Markdown on the evaluation corpus:

- HTML is parsed by a built-in parser based on htmlparser2's tokenizer with the HTML spec's
  tree-construction rules, instead of `parse5`; MathML is converted to LaTeX straight from the
  tree, without an XML round trip; the built-in site adapters run their selectors on a small
  internal engine, in one pass per adapter. Conversion is about 30% faster.
- `htmlToMarkdown` in a minified browser bundle: 651 KB / 313 KB gzipped (5.2: 881 / 369);
  from `webforai/lite`, 435 KB / 162 KB (664 / 216). A Worker with `loaders/fetch`
  (`wrangler deploy --minify`): 654 KiB / 312 KiB gzipped (925 / 385), lite 443 / 165 (713 / 238).
- The package declares `"sideEffects": false`, and `defineSelectorAdapter`'s full CSS selector
  engine is bundled only when you import it.
- The Hacker News adapter now extracts story listings (`/`, `/newest`, `/ask`, `/show`, `/jobs`,
  paginated ranks and `More` links) and standalone comment streams (`/newcomments`, `/threads`) in
  addition to item threads, instead of reducing listing pages to their first story.

Bundled code's licenses are listed in `THIRD_PARTY_NOTICES.md`; all are MIT, ISC or BSD-2-Clause.
