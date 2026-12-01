/**
 * Hacker News adapter.
 *
 * HN is laid out with nested tables and spacer images across three page shapes:
 * - Item threads (`item?id=...`, marked by `table.fatitem`), where comment depth is encoded as
 *   the `indent` attribute on `<td class="ind">` or as a 40px-per-level spacer GIF;
 * - Story listings (`/`, `/newest`, `/front`, `/ask`, `/show`, `/jobs`, ...), where each
 *   `tr.athing` title row is paired with a sibling `td.subtext` metadata row;
 * - Comment streams (`/newcomments`, `/threads?id=...`), where standalone `tr.athing` rows carry
 *   `.commtext` and an `.onstory` link without `tr.comtr`.
 *
 * Generic extraction either collapses these layout tables or loses reply nesting; previously,
 * selecting only the first `.titleline > a` reduced the front page to its #1 story alone.
 */

import type { Element, ElementContent, Nodes as Hast, Properties, RootContent } from "hast";

import { classList, isElement, numericProperty, stringProperty } from "../../utils/hast-fast";
import { compileSelector, selectAllWith, selectWith } from "../../utils/selector";
import type { SiteAdapter } from "../types";

/** The adapter's selectors, compiled once for the internal engine. */
const FATITEM = compileSelector("table.fatitem");
const TABLE_ROWS = compileSelector("tr");
const IND_CELL = compileSelector("td.ind");
const IMAGE = compileSelector("img");
const TITLE_LINK = compileSelector(".titleline > a");
const LEGACY_TITLE_LINK = compileSelector("a.storylink");
const SITE_STR = compileSelector(".sitestr");
const RANK = compileSelector(".rank");
const TOP_TEXT = compileSelector(".toptext");
const SUBTEXT = compileSelector("td.subtext");
const SCORE = compileSelector(".score");
const AGE_LINK = compileSelector(".age > a");
const ANCHORS = compileSelector("a");
const MORE_LINK = compileSelector("a.morelink");
const PAGE_TITLE = compileSelector("title");
const COMMENT_ROWS = compileSelector("tr.comtr, tr.athing.comtr");
const COMMENT_TEXT = compileSelector(".commtext");
const AUTHOR = compileSelector('.hnuser, a[href^="user?id="]');
const ON_STORY_LINK = compileSelector(".onstory > a");

/** For the selector parity tests. */
export const HACKERNEWS_SELECTORS = [
	FATITEM,
	TABLE_ROWS,
	IND_CELL,
	IMAGE,
	TITLE_LINK,
	LEGACY_TITLE_LINK,
	SITE_STR,
	RANK,
	TOP_TEXT,
	SUBTEXT,
	SCORE,
	AGE_LINK,
	ANCHORS,
	MORE_LINK,
	PAGE_TITLE,
	COMMENT_ROWS,
	COMMENT_TEXT,
	AUTHOR,
	ON_STORY_LINK,
].map((selector) => selector.source);

/** Deeper replies stop gaining a quote level: beyond this the output is unreadable. */
const MAX_QUOTE_DEPTH = 6;

const SKIP_TEXT_TAGS = new Set(["script", "style", "noscript", "template"]);

const text = (value: string): ElementContent => ({ type: "text", value });

const element = (tagName: string, children: ElementContent[], properties: Properties = {}): Element => ({
	type: "element",
	tagName,
	properties,
	children,
});

const link = (href: string, children: ElementContent[]): Element => element("a", children, { href });

const textOf = (node: Hast | undefined): string => {
	if (!node) {
		return "";
	}
	if (node.type === "text") {
		return node.value;
	}
	if (isElement(node) && SKIP_TEXT_TAGS.has(node.tagName)) {
		return "";
	}
	if ("children" in node) {
		return (node.children as Hast[]).map(textOf).join("");
	}
	return "";
};

const cleanText = (node: Hast | undefined): string => textOf(node).replace(/\s+/g, " ").trim();

const hasClass = (node: Element, name: string): boolean => classList(node).includes(name);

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

const findStoryLink = (root: Hast): Element | undefined =>
	selectWith(TITLE_LINK, root) ?? selectWith(LEGACY_TITLE_LINK, root);

const storyNodes = (root: Hast): ElementContent[] => {
	const nodes: ElementContent[] = [];

	const titleLink = findStoryLink(root);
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

const pageHeading = (root: Hast, fallback: string): Element => {
	const raw = cleanText(selectWith(PAGE_TITLE, root));
	return element("h1", [text(raw.length > 0 ? raw : fallback)]);
};

const moreParagraph = (root: Hast): Element | undefined => {
	const more = selectWith(MORE_LINK, root);
	const href = more ? stringProperty(more, "href") : undefined;
	if (!(more && href)) {
		return undefined;
	}
	const label = cleanText(more) || "More";
	return element("p", [link(href, [text(label)])]);
};

interface StoryEntry {
	row: Element;
	titleLink: Element;
	subtext: Element | undefined;
}

/** Pairs each `tr.athing` story row with the sibling `td.subtext` row that immediately follows it. */
const collectListingStories = (rows: Element[]): StoryEntry[] => {
	const stories: StoryEntry[] = [];
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i] as Element;
		if (!hasClass(row, "athing") || hasClass(row, "comtr")) {
			continue;
		}
		const titleLink = findStoryLink(row);
		if (!titleLink) {
			continue;
		}
		const nextRow = rows[i + 1];
		const subtext = nextRow && !hasClass(nextRow, "athing") ? selectWith(SUBTEXT, nextRow) : undefined;
		stories.push({ row, titleLink, subtext });
	}
	return stories;
};

const findCommentsLink = (subtext: Element): { href: string; label: string } | undefined => {
	let match: { href: string; label: string } | undefined;
	for (const anchor of selectAllWith(ANCHORS, subtext)) {
		const label = cleanText(anchor);
		const href = stringProperty(anchor, "href");
		if (href && /^(?:\d+\s+comments?|discuss)$/i.test(label)) {
			match = { href, label };
		}
	}
	return match;
};

const collectMetaParts = (subtext: Element): string[] => {
	const parts: string[] = [];
	const score = cleanText(selectWith(SCORE, subtext));
	if (score.length > 0) {
		parts.push(score);
	}
	const author = cleanText(selectWith(AUTHOR, subtext));
	if (author.length > 0) {
		parts.push(`by ${author}`);
	}
	return parts;
};

const buildSubtextInline = (subtext: Element, storyHref: string | undefined): ElementContent[] => {
	const metaParts = collectMetaParts(subtext);
	const ageEl = selectWith(AGE_LINK, subtext);
	const ageText = cleanText(ageEl);
	const ageHref = ageEl ? stringProperty(ageEl, "href") : undefined;
	const comments = findCommentsLink(subtext);

	if (comments) {
		if (ageText.length > 0) {
			metaParts.push(ageText);
		}
		const prefix = metaParts.length > 0 ? ` — ${metaParts.join(" ")} · ` : " — ";
		return [text(prefix), link(comments.href, [text(comments.label)])];
	}

	if (ageText.length > 0) {
		const prefix = metaParts.length > 0 ? ` — ${metaParts.join(" ")} ` : " — ";
		const ageNode = ageHref && ageHref !== storyHref ? link(ageHref, [text(ageText)]) : text(ageText);
		return [text(prefix), ageNode];
	}

	return metaParts.length > 0 ? [text(` — ${metaParts.join(" ")}`)] : [];
};

const buildStoryListItem = ({ row, titleLink, subtext }: StoryEntry): Element => {
	const href = stringProperty(titleLink, "href");
	const titleText = cleanText(titleLink);
	const headline =
		href && titleText.length > 0
			? element("strong", [link(href, [text(titleText)])])
			: element("strong", [...titleLink.children]);

	const inline: ElementContent[] = [headline];
	const site = cleanText(selectWith(SITE_STR, row));
	if (site.length > 0) {
		inline.push(text(` (${site})`));
	}
	if (subtext) {
		inline.push(...buildSubtextInline(subtext, href));
	}
	return element("li", inline);
};

const listingNodes = (root: Hast, stories: StoryEntry[]): RootContent[] => {
	const firstRank = Number.parseInt(cleanText(selectWith(RANK, stories[0]?.row)), 10);
	const listProps: Properties = Number.isFinite(firstRank) && firstRank > 1 ? { start: firstRank } : {};

	const children: RootContent[] = [
		pageHeading(root, "Hacker News"),
		element("ol", stories.map(buildStoryListItem), listProps),
	];

	const more = moreParagraph(root);
	if (more) {
		children.push(more);
	}
	return children;
};

const buildStreamCommentHeader = (row: Element): ElementContent[] => {
	const header: ElementContent[] = [];
	const author = cleanText(selectWith(AUTHOR, row));
	if (author.length > 0) {
		header.push(element("strong", [text(author)]));
	}

	const ageEl = selectWith(AGE_LINK, row);
	const ageText = cleanText(ageEl);
	const ageHref = ageEl ? stringProperty(ageEl, "href") : undefined;
	if (ageText.length > 0) {
		if (header.length > 0) {
			header.push(text(" "));
		}
		header.push(ageHref ? link(ageHref, [text(ageText)]) : text(ageText));
	}

	const onStory = selectWith(ON_STORY_LINK, row);
	const storyHref = onStory ? stringProperty(onStory, "href") : undefined;
	const storyTitle = (onStory ? stringProperty(onStory, "title") : undefined)?.trim() || cleanText(onStory);
	if (storyHref && storyTitle.length > 0) {
		header.push(text(header.length > 0 ? " · on " : "on "));
		header.push(link(storyHref, [text(storyTitle)]));
	}
	return header;
};

/** `/newcomments` and `/threads` use `tr.athing` without `comtr`. */
const streamCommentNodes = (root: Hast, rows: Element[]): RootContent[] => {
	const items: ElementContent[] = [];

	for (const row of rows) {
		if (!hasClass(row, "athing")) {
			continue;
		}
		const body = selectWith(COMMENT_TEXT, row);
		if (!body) {
			continue;
		}
		const header = buildStreamCommentHeader(row);
		const content: ElementContent[] = [
			...(header.length > 0 ? [element("p", header)] : []),
			element("div", [...body.children]),
		];
		items.push(nest(content, commentDepth(row)));
	}

	if (items.length === 0) {
		return [];
	}

	const children: RootContent[] = [pageHeading(root, "New Comments | Hacker News"), ...items];
	const more = moreParagraph(root);
	if (more) {
		children.push(more);
	}
	return children;
};

export const hackernewsAdapter: SiteAdapter = {
	id: "hackernews",

	matches: ({ url }) => {
		if (!url) {
			return false;
		}
		try {
			return new URL(url).hostname === "news.ycombinator.com";
		} catch {
			return false;
		}
	},

	matchesFingerprint: ({ signature }) => Boolean(signature?.ids.has("hnmain") || signature?.classes.has("fatitem")),

	extract: ({ hast }) => {
		const isItemPage =
			selectWith(FATITEM, hast) !== undefined ||
			selectWith(TOP_TEXT, hast) !== undefined ||
			selectAllWith(COMMENT_ROWS, hast).length > 0;

		if (!isItemPage) {
			const rows = selectAllWith(TABLE_ROWS, hast);
			const stories = collectListingStories(rows);
			const isListing =
				stories.length > 1 ||
				(stories.length === 1 &&
					(selectWith(RANK, stories[0]?.row) !== undefined || selectWith(MORE_LINK, hast) !== undefined));

			if (isListing) {
				return { type: "root", children: listingNodes(hast, stories) } satisfies Hast;
			}

			if (stories.length === 0) {
				const stream = streamCommentNodes(hast, rows);
				if (stream.length > 0) {
					return { type: "root", children: stream } satisfies Hast;
				}
			}
		}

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
