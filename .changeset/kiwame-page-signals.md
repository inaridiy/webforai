---
"webforai": patch
---

The learned extractor reads more of the page's own HTML: its structured data (JSON-LD, `og:type`, the meta description, breadcrumbs, a price), where its links point, the elements its `<style>` rules hide, text it repeats (mobile and desktop copies, carousel clones) and image sizes; the sequence model also pools over the DOM containers each block sits in. On WCXB's development split page F1 rises from 0.844 to 0.852; on the held-out split (0.879), WebMainBench (0.861) and WCEB (0.897) it is level with 5.1.0, and pages with half the content missing fall from 4.9% to 4.5% of the held-out split.
