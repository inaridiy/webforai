/**
 * Hacker News adapter.
 *
 * HN is laid out with nested tables and spacer images: comment depth is encoded as the `indent`
 * attribute on a `<td class="ind">` and as the pixel width of a transparent GIF. Generic
 * extraction sees one enormous table, scores it as a single block and returns either everything
 * or nothing, in both cases losing the reply structure that makes a thread readable.
 *
 * This adapter reconstructs the thread as nested blockquotes, which is the natural Markdown
 * representation of a reply chain.
 */

import type { Element, ElementContent, Nodes as Hast, RootContent } from "hast";

import { numericProperty, stringProperty } from "../../utils/hast-fast";
import { compileSelector, selectAllWith, selectWith } from "../../utils/selector";
import type { SiteAdapter } from "../types";

/** The adapter's selectors, compiled once for the internal engine. */
const IND_CELL = compileSelector("td.ind");
const IMAGE = compileSelector("img");
const TITLE_LINK = compileSelector(".titleline > a");
const TOP_TEXT = compileSelector(".toptext");
const COMMENT_ROWS = compileSelector("tr.comtr, tr.athing.comtr");
const COMMENT_TEXT = compileSelector(".commtext");
const AUTHOR = compileSelector(".hnuser");

/** For the selector parity tests. */
export const HACKERNEWS_SELECTORS = [IND_CELL, IMAGE, TITLE_LINK, TOP_TEXT, COMMENT_ROWS, COMMENT_TEXT, AUTHOR].map(
	(selector) => selector.source,
);

/** Deeper replies stop gaining a quote level: beyond this the output is unreadable. */
const MAX_QUOTE_DEPTH = 6;

const text = (value: string): ElementContent => ({ type: "text", value });

const element = (tagName: string, children: ElementContent[]): Element => ({
	type: "element",
	tagName,
	properties: {},
	children,
});

/** Comment indent, read from the `indent` attribute with the spacer width as a fallback. */
const commentDepth = (row: Element): number => {
	const cell = selectWith(IND_CELL, row);
	if (!cell) {
		return 0;
	}

	const indent = numericProperty(cell, "indent");
	if (indent !== undefined) {
		return indent;
	}

	// Older markup only carries the spacer image, which is 40px per level.
	const spacer = selectWith(IMAGE, cell);
	const width = spacer ? numericProperty(spacer, "width") : undefined;
	return width === undefined ? 0 : Math.round(width / 40);
};

/**
 * Wraps a comment's nodes in one container, then in `depth` levels of blockquote.
 *
 * The container matters at depth 0: a top-level comment is its author line *and* its body, and
 * returning only the first node dropped every top-level comment's text.
 */
const nest = (content: ElementContent[], depth: number): ElementContent => {
	let current: ElementContent = element("div", content);
	for (let level = 0; level < Math.min(depth, MAX_QUOTE_DEPTH); level++) {
		current = element("blockquote", [current]);
	}
	return current;
};

const storyNodes = (root: Hast): ElementContent[] => {
	const nodes: ElementContent[] = [];

	const titleLink = selectWith(TITLE_LINK, root);
	if (titleLink) {
		nodes.push(element("h1", [...titleLink.children]));

		const href = stringProperty(titleLink, "href");
		if (href && /^https?:/.test(href)) {
			nodes.push(element("p", [{ ...titleLink, children: [text(href)] }]));
		}
	}

	// Ask HN and similar posts carry a body above the comments.
	const topText = selectWith(TOP_TEXT, root);
	if (topText) {
		nodes.push(element("div", [...topText.children]));
	}

	return nodes;
};

const commentNodes = (root: Hast): ElementContent[] => {
	const nodes: ElementContent[] = [];

	for (const row of selectAllWith(COMMENT_ROWS, root)) {
		const body = selectWith(COMMENT_TEXT, row);
		if (!body) {
			continue; // collapsed or flagged
		}

		const author = selectWith(AUTHOR, row);
		const header = author ? [element("strong", [...author.children])] : [];

		const content: ElementContent[] = [
			...(header.length > 0 ? [element("p", header)] : []),
			element("div", [...body.children]),
		];

		nodes.push(nest(content, commentDepth(row)));
	}

	return nodes;
};

export const hackernewsAdapter: SiteAdapter = {
	id: "hackernews",

	matches: ({ url }) => {
		if (!url) {
			return false;
		}
		try {
			return /(^|\.)ycombinator\.com$/.test(new URL(url).hostname);
		} catch {
			return false;
		}
	},

	matchesFingerprint: ({ signature }) => Boolean(signature?.ids.has("hnmain") || signature?.classes.has("fatitem")),

	extract: ({ hast }) => {
		const story = storyNodes(hast);
		const comments = commentNodes(hast);

		if (story.length === 0 && comments.length === 0) {
			return undefined;
		}

		const children: RootContent[] = [...story];
		if (comments.length > 0) {
			children.push(element("h2", [text("Comments")]));
			children.push(...comments);
		}

		return { type: "root", children } satisfies Hast;
	},
};
