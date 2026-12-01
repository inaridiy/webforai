import type {
	Heading,
	Link,
	List,
	ListItem,
	Nodes as Mdast,
	Paragraph,
	Parent,
	PhrasingContent,
	RootContent,
} from "mdast";
import { filter } from "unist-util-filter";

const DECLATION_TYPES = ["blockquote", "strong", "emphasis", "delete"];

const emptyDeclarationFilter = (node: Mdast) => {
	if (!DECLATION_TYPES.includes(node.type)) {
		return true;
	}
	if ((node as Parent).children.length === 0) {
		return false;
	}

	return true;
};

const trimEdge = (children: PhrasingContent[], edge: "start" | "end"): PhrasingContent[] => {
	const index = edge === "start" ? 0 : children.length - 1;
	const node = children[index];
	if (node?.type !== "text") {
		return children;
	}
	const value = edge === "start" ? node.value.trimStart() : node.value.trimEnd();
	const copy = [...children];
	if (value.length === 0) {
		copy.splice(index, 1);
	} else {
		copy[index] = { ...node, value };
	}
	return copy;
};

/**
 * Splits a paragraph around the display formulas it contains.
 *
 * MediaWiki writes block formulas inline in the sentence that introduces them ("the equality
 * <math display="block">…</math> where"). A block `math` node inside a paragraph serialises as
 * `$$` glued to the surrounding words, which no Markdown renderer reads as a formula. The browser
 * puts the formula on its own line, and so does this.
 */
const liftDisplayMath = (paragraph: Paragraph): RootContent[] | undefined => {
	if (!paragraph.children.some((child) => (child as Mdast).type === "math")) {
		return undefined;
	}

	const out: RootContent[] = [];
	let run: PhrasingContent[] = [];
	const flush = () => {
		const trimmed = trimEdge(trimEdge(run, "start"), "end");
		if (trimmed.length > 0) {
			out.push({ ...paragraph, children: trimmed });
		}
		run = [];
	};

	for (const child of paragraph.children) {
		if ((child as Mdast).type === "math") {
			flush();
			out.push(child as unknown as RootContent);
		} else {
			run.push(child);
		}
	}
	flush();
	return out;
};

const liftDisplayMathIn = (node: Mdast): void => {
	if (!("children" in node)) {
		return;
	}
	const parent = node as Parent;
	for (let index = 0; index < parent.children.length; index++) {
		const child = parent.children[index] as Mdast;
		const lifted = child.type === "paragraph" ? liftDisplayMath(child) : undefined;
		if (lifted) {
			parent.children.splice(index, 1, ...(lifted as Parent["children"]));
			index += lifted.length - 1;
			continue;
		}
		liftDisplayMathIn(child);
	}
};

const isBlank = (node: PhrasingContent): boolean =>
	node.type === "break" || (node.type === "text" && node.value.trim() === "");

const trimEdges = (children: PhrasingContent[]): PhrasingContent[] => {
	let start = 0;
	let end = children.length;
	while (start < end && isBlank(children[start])) {
		start += 1;
	}
	while (end > start && isBlank(children[end - 1])) {
		end -= 1;
	}
	return children.slice(start, end);
};

/**
 * Splits phrasing content at runs of two or more breaks (a `<br><br>` the page uses as a
 * paragraph gap) and trims breaks at the edges of each part, which would render as stray
 * backslashes. Single breaks inside a part stay.
 */
const splitAtBreakRuns = (children: PhrasingContent[]): PhrasingContent[][] => {
	const parts: PhrasingContent[][] = [];
	let current: PhrasingContent[] = [];
	let breaks = 0;
	let pending: PhrasingContent[] = [];
	for (const phrasing of children) {
		if (isBlank(phrasing)) {
			breaks += phrasing.type === "break" ? 1 : 0;
			pending.push(phrasing);
			continue;
		}
		if (breaks >= 2) {
			parts.push(current);
			current = [];
		} else {
			current.push(...pending);
		}
		pending = [];
		breaks = 0;
		current.push(phrasing);
	}
	parts.push(current);
	return parts.map(trimEdges).filter((part) => part.length > 0);
};

/**
 * Tidies hard breaks, which Markdown writes as a trailing backslash: a paragraph is split where
 * the page leaves a blank line with `<br><br>`, and breaks at the start or end of a paragraph or
 * heading are dropped. A paragraph left with nothing is removed.
 */
const tidyBreaks = (node: Mdast): void => {
	if (!("children" in node)) {
		return;
	}
	const parent = node as Parent;
	for (let index = 0; index < parent.children.length; index++) {
		const child = parent.children[index] as Mdast;
		if (child.type === "heading" && child.children.some((c) => c.type === "break")) {
			child.children = trimEdges(child.children);
		} else if (child.type === "paragraph" && child.children.some((c) => c.type === "break")) {
			const parts = splitAtBreakRuns(child.children).map((children) => ({ ...child, children }));
			parent.children.splice(index, 1, ...(parts as Parent["children"]));
			index += parts.length - 1;
			continue;
		}
		tidyBreaks(child);
	}
};

const ATTENTION = new Set(["strong", "emphasis", "delete"]);

/** Strips whitespace from the edges of an attention node's text; reports what was removed. */
const stripEdgeWhitespace = (inner: PhrasingContent[]): { lead: boolean; trail: boolean } => {
	const first = inner[0];
	const last = inner[inner.length - 1];
	const lead = first?.type === "text" && /^\s/.test(first.value);
	const trail = last?.type === "text" && /\s$/.test(last.value);
	if (lead && first.type === "text") {
		first.value = first.value.trimStart();
	}
	if (trail && last.type === "text") {
		last.value = last.value.trimEnd();
	}
	return { lead, trail };
};

/** Adds a space to the text on one side of `index`, or a new text node if there is none. */
const spaceBeside = (children: Parent["children"], index: number, side: "before" | "after"): number => {
	const neighbour = children[side === "before" ? index - 1 : index + 1] as Mdast | undefined;
	if (neighbour?.type === "text") {
		if (side === "before" && !/\s$/.test(neighbour.value)) {
			neighbour.value += " ";
		} else if (side === "after" && !/^\s/.test(neighbour.value)) {
			neighbour.value = ` ${neighbour.value}`;
		}
		return 0;
	}
	// At the edge of the parent a space would only be encoded (`&#x20;`); between two nodes
	// that are not text it separates them.
	if (!neighbour) {
		return 0;
	}
	children.splice(side === "before" ? index : index + 1, 0, { type: "text", value: " " } as Parent["children"][number]);
	return 1;
};

/**
 * Moves whitespace at the edges of strong/emphasis/delete outside them. `<b>WIN55 </b>next`
 * would otherwise become `**WIN55 **next`, which Markdown does not read as bold: a closing
 * delimiter may not follow whitespace. A node left with no text is replaced by the space.
 */
const hoistAttentionWhitespace = (node: Mdast): void => {
	if (!("children" in node)) {
		return;
	}
	const parent = node as Parent;
	for (let index = 0; index < parent.children.length; index++) {
		const child = parent.children[index] as Mdast;
		hoistAttentionWhitespace(child);
		if (!(ATTENTION.has(child.type) && "children" in child)) {
			continue;
		}
		const inner = child.children as PhrasingContent[];
		const { lead, trail } = stripEdgeWhitespace(inner);
		if (inner.every((phrasing) => phrasing.type === "text" && phrasing.value === "")) {
			// `<b> </b>`: keep only the separation, and only between two neighbours.
			parent.children.splice(index, 1);
			if ((lead || trail) && index > 0 && index < parent.children.length) {
				spaceBeside(parent.children, index - 1, "after");
			}
			index -= 1;
			continue;
		}
		if (lead) {
			index += spaceBeside(parent.children, index, "before");
		}
		if (trail) {
			spaceBeside(parent.children, index, "after");
		}
	}
};

const plainText = (node: Mdast): string =>
	"value" in node ? node.value : "children" in node ? (node.children as Mdast[]).map(plainText).join("") : "";

const normalizeTitle = (value: string): string => value.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Drops a heading that repeats the heading right before it at the same level.
 */
const dropRepeatedHeadings = (node: Mdast): void => {
	if (!("children" in node)) {
		return;
	}
	const parent = node as Parent;
	for (let index = parent.children.length - 1; index > 0; index--) {
		const child = parent.children[index] as Mdast;
		const previous = parent.children[index - 1] as Mdast;
		const title = child.type === "heading" ? normalizeTitle(plainText(child)) : "";
		if (
			title !== "" &&
			child.type === "heading" &&
			previous.type === "heading" &&
			child.depth === previous.depth &&
			title === normalizeTitle(plainText(previous))
		) {
			parent.children.splice(index, 1);
		}
	}
	for (const child of parent.children) {
		dropRepeatedHeadings(child as Mdast);
	}
};

/**
 * Tightens lists whose items are single paragraphs (with optional nested lists).
 *
 * `hast-util-to-mdast` marks `<ol><li><p>…</p></li></ol>` (Substack, WordPress, Notion) as
 * loose (`spread: true`), emitting blank lines between every item. When every item in a list
 * holds only a single paragraph (plus at most a nested list), tight Markdown reads cleaner and
 * saves tokens.
 */
const tightenLists = (node: Mdast): void => {
	if (!("children" in node)) {
		return;
	}
	const parent = node as Parent;
	for (const child of parent.children) {
		tightenLists(child as Mdast);
	}
	if (node.type !== "list") {
		return;
	}
	const list = node as List;
	const canTighten = list.children.every((item: ListItem) => {
		if (item.children.length === 1) {
			return item.children[0].type === "paragraph";
		}
		if (item.children.length === 2) {
			return item.children[0].type === "paragraph" && item.children[1].type === "list";
		}
		return false;
	});
	if (canTighten) {
		list.spread = false;
		for (const item of list.children) {
			item.spread = false;
		}
	}
};

const collectHeadingTexts = (node: Mdast, out: Set<string>): void => {
	if (node.type === "heading") {
		const text = normalizeTitle(plainText(node));
		if (text) {
			out.add(text);
		}
	}
	if ("children" in node) {
		for (const child of (node as Parent).children) {
			collectHeadingTexts(child as Mdast, out);
		}
	}
};

const inspectTocParagraph = (paragraph: Paragraph, headings: Set<string>): { fragment: boolean; matched: boolean } => {
	const meaningful = paragraph.children.filter(
		(phrasing) => !(phrasing.type === "text" && phrasing.value.trim() === ""),
	);
	if (meaningful.length !== 1 || meaningful[0].type !== "link") {
		return { fragment: false, matched: false };
	}
	const link = meaningful[0] as Link;
	if (!link.url.startsWith("#")) {
		return { fragment: false, matched: false };
	}
	return { fragment: true, matched: headings.has(normalizeTitle(plainText(link))) };
};

const analyzeTocList = (
	list: List,
	headings: Set<string>,
): { total: number; fragmentLinks: number; matchedHeadings: number } => {
	const stats = { total: 0, fragmentLinks: 0, matchedHeadings: 0 };
	const visitList = (current: List): void => {
		for (const item of current.children) {
			for (const child of item.children) {
				if (child.type === "list") {
					visitList(child);
				} else if (child.type === "paragraph") {
					stats.total += 1;
					const { fragment, matched } = inspectTocParagraph(child, headings);
					stats.fragmentLinks += Number(fragment);
					stats.matchedHeadings += Number(matched);
				}
			}
		}
	};
	visitList(list);
	return stats;
};

/**
 * Drops in-page Table of Contents lists whose `#fragment` links duplicate headings already
 * present in the document.
 */
const dropDuplicateTocLists = (root: Mdast): void => {
	const headings = new Set<string>();
	collectHeadingTexts(root, headings);
	if (headings.size < 2) {
		return;
	}
	const visit = (node: Mdast): void => {
		if (!("children" in node)) {
			return;
		}
		const parent = node as Parent;
		for (let index = parent.children.length - 1; index >= 0; index--) {
			const child = parent.children[index] as Mdast;
			if (child.type === "list") {
				const stats = analyzeTocList(child as List, headings);
				if (
					stats.total >= 3 &&
					stats.fragmentLinks / stats.total >= 0.8 &&
					(stats.matchedHeadings / stats.fragmentLinks >= 0.5 ||
						(stats.fragmentLinks === stats.total && stats.total >= 4))
				) {
					parent.children.splice(index, 1);
					continue;
				}
			}
			visit(child);
		}
	};
	visit(root);
};

const containsExternalLink = (node: Mdast): boolean => {
	if (node.type === "link") {
		const url = (node as Link).url ?? "";
		return url.length > 0 && !url.startsWith("#");
	}
	if ("children" in node) {
		return (node as Parent).children.some((child) => containsExternalLink(child as Mdast));
	}
	return false;
};

const TOC_HEADING = /^(?:table of contents|contents|in this article|on this page|目次|もくじ)$/i;

/**
 * Removes trailing empty headings at the end of the document and orphaned Table-of-Contents
 * headings left empty after their TOC list was dropped. Mid-document eyebrow/kicker headings
 * (common on service/landing pages) and linked headings are preserved.
 */
const pruneEmptyHeadings = (root: Mdast): void => {
	if (!("children" in root)) {
		return;
	}
	const parent = root as Parent;
	const hasBody = parent.children.some((child) => (child as Mdast).type !== "heading");
	if (!hasBody) {
		return;
	}
	// 1. Remove orphaned TOC headings immediately followed by another heading or EOF.
	for (let index = parent.children.length - 1; index >= 0; index--) {
		const child = parent.children[index] as Mdast;
		if (child.type !== "heading" || containsExternalLink(child)) {
			continue;
		}
		const next = parent.children[index + 1] as Mdast | undefined;
		if (
			TOC_HEADING.test(plainText(child).trim()) &&
			(!next || (next.type === "heading" && (next as Heading).depth <= (child as Heading).depth))
		) {
			parent.children.splice(index, 1);
		}
	}
	// 2. Remove unlinked trailing headings at the end of the document with zero content after them.
	while (parent.children.length > 0) {
		const last = parent.children[parent.children.length - 1] as Mdast;
		if (last.type === "heading" && !containsExternalLink(last)) {
			parent.children.pop();
		} else {
			break;
		}
	}
};

/** Extracts the sole link when a paragraph wraps a single `<a>` (ignoring edge whitespace). */
const soleLinkOf = (node: Mdast): Link | undefined => {
	if (node.type !== "paragraph") {
		return undefined;
	}
	const meaningful = (node as Paragraph).children.filter(
		(child) => !(child.type === "text" && child.value.trim() === ""),
	);
	if (meaningful.length === 1 && meaningful[0].type === "link") {
		const link = meaningful[0] as Link;
		if (link.url && !link.url.startsWith("#")) {
			return link;
		}
	}
	return undefined;
};

const isImageOnlyLink = (link: Link): boolean => {
	const meaningful = link.children.filter((child) => !(child.type === "text" && child.value.trim() === ""));
	return meaningful.length > 0 && meaningful.every((child) => child.type === "image");
};

/**
 * Deduplicates consecutive sibling paragraphs that all link to the exact same URL.
 *
 * Listing and product cards frequently wrap thumbnail, brand, title, price and comment count in
 * separate links to the same destination, repeating the URL 3–5 times per item. Keeping the link
 * on the primary title paragraph and unwrapping the redundant link wrappers on its siblings keeps
 * every word of text while removing repetitive URL clutter.
 */
const unwrapDuplicateLinks = (children: Mdast[], start: number, end: number): void => {
	let primary = -1;
	for (let i = start; i < end; i++) {
		const link = soleLinkOf(children[i]);
		if (link && !isImageOnlyLink(link) && plainText(link).trim().length > 0) {
			primary = i;
			break;
		}
	}
	if (primary < 0) {
		return;
	}
	for (let i = start; i < end; i++) {
		if (i === primary) {
			continue;
		}
		const link = soleLinkOf(children[i]);
		if (link) {
			(children[i] as Paragraph).children = link.children;
		}
	}
};

const consolidateCardLinks = (node: Mdast): void => {
	if (!("children" in node)) {
		return;
	}
	const parent = node as Parent;
	for (const child of parent.children) {
		consolidateCardLinks(child as Mdast);
	}
	const children = parent.children as Mdast[];
	let start = 0;
	while (start < children.length) {
		const firstLink = soleLinkOf(children[start]);
		if (!firstLink) {
			start += 1;
			continue;
		}
		let end = start + 1;
		while (end < children.length && soleLinkOf(children[end])?.url === firstLink.url) {
			end += 1;
		}
		if (end - start >= 2) {
			unwrapDuplicateLinks(children, start, end);
		}
		start = end;
	}
};

export interface ExtractMdastOptions {
	/** Drop in-page duplicate TOC lists and headings left empty by extraction. Default `false`. */
	pruneExtracted?: boolean;
}

export const extractMdast = (node: Mdast, options?: ExtractMdastOptions) => {
	// The filter cascades: when nothing is left (a document of one empty `<i>`), it removes the
	// root too and returns nothing, so an empty root stands in for it.
	const extracted =
		filter(node, (node) => {
			if (!emptyDeclarationFilter(node as Mdast)) {
				return false;
			}
			return true;
		}) ?? ({ type: "root", children: [] } as Mdast);
	if (extracted) {
		liftDisplayMathIn(extracted as Mdast);
		tidyBreaks(extracted as Mdast);
		hoistAttentionWhitespace(extracted as Mdast);
		tightenLists(extracted as Mdast);
		consolidateCardLinks(extracted as Mdast);
		if (options?.pruneExtracted) {
			dropDuplicateTocLists(extracted as Mdast);
		}
		dropRepeatedHeadings(extracted as Mdast);
		if (options?.pruneExtracted) {
			pruneEmptyHeadings(extracted as Mdast);
		}
	}
	return extracted as Mdast;
};
