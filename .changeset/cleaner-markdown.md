---
"webforai": patch
---

Cleaner Markdown: a dollar sign in prices is no longer escaped unless the page has math; Qiita's Mermaid diagrams become `mermaid` code blocks and Zenn's link cards become plain links; small decorative images (icons, avatars, tracking pixels) are dropped while emoji images keep their `alt` text and formula images are kept; a code block's language is read from a wrapper's `data-lang` (not from a natural-language locale); lists of one-paragraph items are written tight; a card that repeats its link around the title and the teaser becomes one link; a repeated table of contents and empty headings are removed; a document that opens with `## Title` starts at `# Title`; and Blogger's sidebar widgets are left out.
