---
"webforai": minor
---

More pages are converted by a site adapter: Amazon product pages (title, price, availability, feature bullets, description, specifications and customer reviews, without the sponsored carousels around them), MDN, Discourse forums, shared ChatGPT and Claude conversations, Bluesky and Mastodon posts, and Starlight, Nextra, Mintlify and Fumadocs documentation sites. GitHub, MDN, Qiita, Zenn, Stack Overflow, npm, note and Reddit are also recognised by their HTML when served from another host, and a YouTube watch page lists its chapters. When an adapter declines a page or returns under 40 characters, `runAdapters` now tries the next matching adapter before falling back to generic extraction.
