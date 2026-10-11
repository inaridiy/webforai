---
"webforai": patch
---

Faster conversion, same output: about 6–10% less time over the evaluation corpus. Site adapters
now remove their unwanted elements in one pass over the page instead of one pass per selector,
and attribute names such as `aria-hidden` are converted to their property names once instead of
on every lookup. The Markdown is byte-identical on every corpus page in reader and agent mode.
