import { selectAll } from "hast-util-select";
import { describe, expect, it } from "vitest";

import { parseHtml } from "./parse-html";
import { compileSelector, selectAllWith, selectWith } from "./selector";

const PAGE = `
<html lang="en"><head><meta name="description" content="d"><title>t</title></head><body>
<header class="site-header"><nav><ul><li><a href="/">Home</a></li><li class="active"><a href="https://x.dev/docs.pdf" rel="nofollow noopener">Docs</a></li></ul></nav></header>
<main id="mainbar">
  <article class="post markdown-body" data-testid="issue-body" lang="en-US">
    <h1 class="entry-title Title">Title</h1>
    <div class="vp-doc"><div><p>One <span class="sr-only">hidden</span></p><p>Two</p></div></div>
    <section><p class="note">Three</p><button aria-hidden="true" class="icon-copy">copy</button></section>
    <table><tr class="athing comtr"><td class="ind"><img src="s.gif"></td><td><span class="commtext">c</span></td></tr></table>
  </article>
  <aside class="social-share"><a href="#" class="share-buttons">share</a></aside>
  <shreddit-post><div slot="text-body">body</div></shreddit-post>
</main></body></html>`;

const SELECTORS = [
	"article",
	"*",
	"#mainbar",
	".post.markdown-body",
	"article .markdown, .vp-doc > div",
	".vp-doc > div",
	"main p",
	"article section p.note",
	"ul li > a",
	"div > p",
	"[data-testid='issue-body']",
	'[data-testid="issue-body"]',
	"[aria-hidden='true'][class*='icon']",
	"[class*='Title'], [class*='fileName']",
	"[lang|=en]",
	"[href^='https']",
	"[href$='.pdf']",
	"[rel~='nofollow']",
	"[rel~='follow']",
	"shreddit-post [slot='text-body']",
	"tr.comtr, tr.athing.comtr",
	".titleline > a",
	"td.ind img",
	"meta",
	"html",
	".sr-only, button, .social-share, .share-buttons",
];

describe("the internal selector engine matches hast-util-select", () => {
	const tree = parseHtml(PAGE);
	for (const selector of SELECTORS) {
		it(selector, () => {
			const compiled = compileSelector(selector);
			expect(selectAllWith(compiled, tree)).toEqual(selectAll(selector, tree));
			for (const subtree of selectAll(selector, tree).slice(0, 2)) {
				expect(selectAllWith(compiled, subtree)).toEqual(selectAll(selector, subtree));
			}
			expect(selectWith(compiled, tree)).toBe(selectAll(selector, tree)[0]);
		});
	}

	it("rejects what it does not support instead of matching nothing", () => {
		for (const selector of ["a:not(.x)", "p + p", "li ~ li", "a::before", "", "a >"]) {
			expect(() => compileSelector(selector)).toThrow();
		}
	});
});
