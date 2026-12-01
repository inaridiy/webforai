---
"webforai": patch
---

The learned extractor reads more of the page's own HTML: its structured data (JSON-LD, `og:type`, the meta description, breadcrumbs, a price), where its links point, the elements its `<style>` rules hide, text it repeats (mobile and desktop copies, carousel clones) and image sizes; the sequence model also pools over the DOM containers each block sits in. On WCXB's development split page F1 rises from 0.844 to 0.852; on the held-out split (0.879), WebMainBench (0.861) and WCEB (0.897) it is level with 5.1.0 within the measurement's interval (pages with half the content missing: 4.5% of the held-out split, 4.9% at 5.1.0). Conversion takes about 1.25 times as long as 5.1.0 on the corpus; `webforai/lite` takes as long as 5.1.0.
