---
"webforai": patch
---

Untrusted HTML can no longer stall a conversion. A `<pre>` of 100,000 blank lines took about a
minute (code language guessing now runs in linear time and reads at most the first 8 KB of a
block), and long runs of empty inline elements such as `<b></b>` took tens of seconds (whitespace
minification now finds each boundary in one pass; the Markdown is unchanged). Comments also end at
`--!>`, `</script>` inside `<!-- <script>` stays script text, and U+0000 no longer reaches the
Markdown, as in the HTML spec.
