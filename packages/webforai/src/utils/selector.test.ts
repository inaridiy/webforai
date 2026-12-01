import { selectAll } from "hast-util-select";
import { describe, expect, it } from "vitest";

import { AMAZON_SELECTORS } from "../adapters/sites/amazon";
import { DECLARATIVE_SPECS } from "../adapters/sites/declarative";
import { HACKERNEWS_SELECTORS } from "../adapters/sites/hackernews";
import { CODE_FILENAME_SELECTORS } from "../mdast-handlers/custom-div-handler";
import { parseHtml } from "./parse-html";
import {
	type AttributeTest,
	type Complex,
	type Compound,
	compileSelector,
	selectAllWith,
	selectWith,
} from "./selector";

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

/**
 * Every selector webforai's own code runs on the internal engine, read from the modules that run
 * them, so a selector added later is covered without editing this file.
 */
const builtinSelectors = (): string[] => {
	const lists = DECLARATIVE_SPECS.flatMap((spec) => [
		...spec.content,
		...(spec.remove ?? []),
		...(spec.remove?.length ? [spec.remove.join(", ")] : []),
	]);
	const all = [...lists, ...AMAZON_SELECTORS, ...HACKERNEWS_SELECTORS, CODE_FILENAME_SELECTORS.source, "html", "meta"];
	return [...new Set(all)];
};

const VOID = new Set(["img", "meta", "br", "hr", "input", "link"]);

/** An attribute value that passes (or, with `miss`, narrowly fails) one attribute test. */
const attributeValue = ({ op, value }: AttributeTest, miss: boolean): string => {
	const v = miss ? `${value.slice(0, -1)}${value.endsWith("Z") ? "Y" : "Z"}` : value;
	switch (op) {
		case "":
			return miss ? "" : "1";
		case "=":
			return v;
		case "~=":
			return `x ${v} y`;
		case "|=":
			return `${v}-x`;
		case "^=":
			return `${v}-tail`;
		case "$=":
			return `head-${v}`;
		default:
			return `head-${v}-tail`;
	}
};

const escapeAttribute = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** Opening tag (with any table context it needs) and closing for one compound. */
const renderCompound = (compound: Compound, parentTag: string | undefined, miss: boolean): [string, string, string] => {
	const tag = compound.tag ?? "section";
	const classes = [...compound.classes];
	const attributes: string[] = [];
	if (compound.ids.length > 0) {
		attributes.push(`id="${compound.ids[0]}"`);
	}
	for (const test of compound.attributes) {
		const value = attributeValue(test, miss);
		if (test.attribute === "class") {
			classes.push(value);
		} else if (!(miss && test.op === "")) {
			attributes.push(`${test.attribute}="${escapeAttribute(value)}"`);
		}
	}
	if (classes.length > 0) {
		attributes.push(`class="${classes.join(" ")}"`);
	}
	const open = `<${tag}${attributes.map((attribute) => ` ${attribute}`).join("")}>`;
	let before = "";
	let after = "";
	if ((tag === "td" || tag === "th") && parentTag !== "tr") {
		before = "<table><tbody><tr>";
		after = "</tr></tbody></table>";
	} else if (tag === "tr" && parentTag !== "tbody" && parentTag !== "table") {
		before = "<table><tbody>";
		after = "</tbody></table>";
	}
	return [`${before}${open}`, VOID.has(tag) ? "" : `</${tag}>${after}`, tag];
};

/** Markup that one alternative of a selector matches (or, with `miss`, nearly matches). */
const renderComplex = (complex: Complex, miss: boolean): string => {
	let html = "<span>target text</span>";
	// Innermost first; the near miss alters the innermost compound only.
	const parts = complex.map((part, index) => ({ ...part, miss: miss && index === 0 }));
	const outerTags: Array<string | undefined> = [];
	for (let index = parts.length - 1; index >= 0; index--) {
		outerTags[index] = index === parts.length - 1 ? undefined : parts[index + 1]?.compound.tag ?? "section";
	}
	for (let index = 0; index < parts.length; index++) {
		const part = parts[index] as (typeof parts)[number];
		const [open, close, tag] = renderCompound(part.compound, outerTags[index], part.miss);
		if (VOID.has(tag)) {
			html = open;
		} else {
			html = `${open}${html}${close}`;
		}
		// A descendant combinator gets an element in between, so it is not tested as a child one.
		if (index < parts.length - 1 && part.combinator === " ") {
			html = `<div class="gap">${html}</div>`;
		}
	}
	return html;
};

describe("every built-in selector matches what hast-util-select matches", () => {
	const selectors = builtinSelectors();
	const generated = selectors
		.flatMap((selector) =>
			compileSelector(selector).alternatives.flatMap((complex) => [
				renderComplex(complex, false),
				renderComplex(complex, true),
			]),
		)
		.join("\n");
	const trees = { PAGE: parseHtml(PAGE), generated: parseHtml(generated) };

	it("covers the selectors of the declarative, Amazon and Hacker News adapters", () => {
		expect(selectors.length).toBeGreaterThan(150);
		expect(selectors).toContain("#productTitle");
		expect(selectors).toContain("[data-message-author-role]");
		expect(selectors).toContain(".titleline > a");
	});

	for (const selector of selectors) {
		it(selector, () => {
			const compiled = compileSelector(selector);
			for (const tree of Object.values(trees)) {
				const expected = selectAll(selector, tree);
				expect(selectAllWith(compiled, tree)).toEqual(expected);
				for (const subtree of expected.slice(0, 3)) {
					expect(selectAllWith(compiled, subtree)).toEqual(selectAll(selector, subtree));
				}
			}
			// Not vacuous: the generated markup holds a match for every selector except `html`,
			// which a fragment parse never produces.
			if (selector !== "html") {
				expect(selectAll(selector, trees.generated).length).toBeGreaterThan(0);
			}
		});
	}
});
