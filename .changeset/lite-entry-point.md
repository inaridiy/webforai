---
"webforai": minor
---

`webforai/lite`: the same `htmlToMarkdown`, `htmlToMarkdownWithMetadata` and `htmlToMdast`, with the site adapters and the learned block classifier's tree models but without its sequence model, for projects with a strict bundle budget. In an esbuild browser bundle (`--minify`) `htmlToMarkdown` from `webforai/lite` is 649 KB (210 KB gzipped); from `webforai` it is 866 KB (361 KB gzipped), up from 782 KB (281 KB) in 5.1.0, because the default extractor's sequence model is larger. The model weights now ship in a packed form (tree ensembles stored as base64 bytes, int4 embeddings, packed scales) that is unpacked once, on first use.
