---
"webforai": patch
---

Cleaner Markdown: a dollar sign in prices is no longer escaped unless the page has math; Qiita's Mermaid diagrams become `mermaid` code blocks and Zenn's link cards become plain links; small decorative images (icons, avatars, tracking pixels) are dropped while emoji images keep their `alt` text and formula images are kept; a code block's language is read from a wrapper's `data-lang` (not from a natural-language locale); lists of one-paragraph items are written tight; when a card's thumbnail, title and teaser are separate paragraphs linking to the same page, the link is kept once and the text of all of them stays; an in-page table of contents that only repeats the headings, and headings left empty by extraction, are removed; and Blogger's sidebar widgets are left out.
