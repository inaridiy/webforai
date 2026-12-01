/**
 * Rescues structured content embedded inside elements that sanitization would otherwise drop.
 *
 * Publishing platforms routinely place Mermaid diagram source or link-card targets inside
 * `<iframe data-content="…">` (Qiita, Zenn) or raw `<div class="mermaid">` blocks. Because
 * `<iframe>` is stripped as non-content before extraction, those sections otherwise turn into
 * empty headings or broken prose ("see the links below"). Converting them to ordinary `<pre>`
 * and `<a>` elements up front lets both site adapters and the generic extractor keep them.
 */

import type { Element, ElementContent, Nodes as Hast, Parent } from "hast";
import { classList, isElement, stringProperty } from "./hast-fast";

const MERMAID_START =
	/^\s*(?:graph\s+(?:TB|TD|BT|RL|LR)\b|flowchart\s+(?:TB|TD|BT|RL|LR)\b|sequenceDiagram\b|classDiagram\b|stateDiagram(?:-v2)?\b|erDiagram\b|gantt\b|pie\b|journey\b|gitGraph\b|mindmap\b|timeline\b|quadrantChart\b|xychart-beta\b|C4Context\b)/;

const decodeEntities = (value: string): string =>
	value
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&amp;/g, "&");

const extractMermaidFromIframe = (element: Element): string | undefined => {
	const src = (stringProperty(element, "src") ?? "").toLowerCase();
	if (!src.includes("mermaid")) {
		return undefined;
	}
	const raw = stringProperty(element, "data-content");
	if (!raw) {
		return undefined;
	}
	let source = raw.trim();
	if (source.startsWith("{")) {
		try {
			const parsed = JSON.parse(source) as { data?: unknown; code?: unknown; content?: unknown };
			const candidate = parsed.data ?? parsed.code ?? parsed.content;
			if (typeof candidate === "string") {
				source = candidate;
			}
		} catch {
			// Fall back to raw content below.
		}
	} else if (source.includes("%0A") || source.includes("%20")) {
		try {
			source = decodeURIComponent(source);
		} catch {
			// Keep raw content.
		}
	}
	const decoded = decodeEntities(source).trim();
	return decoded.length > 0 ? decoded : undefined;
};

const extractLinkCardFromIframe = (element: Element): string | undefined => {
	const src = (stringProperty(element, "src") ?? "").toLowerCase();
	if (!(src.includes("embed") && src.includes("card"))) {
		return undefined;
	}
	const raw = stringProperty(element, "data-content")?.trim();
	if (!raw) {
		return undefined;
	}
	let decoded = raw;
	try {
		decoded = decodeURIComponent(raw).trim();
	} catch {
		// Keep raw value.
	}
	if (/^https?:\/\/\S+$/i.test(decoded)) {
		return decoded;
	}
	return undefined;
};

const textOf = (node: Hast): string =>
	node.type === "text" ? node.value : "children" in node ? (node.children as Hast[]).map(textOf).join("") : "";

const makeMermaidPre = (source: string): Element => ({
	type: "element",
	tagName: "pre",
	properties: { dataLanguage: "mermaid" },
	children: [
		{
			type: "element",
			tagName: "code",
			properties: { className: ["language-mermaid"] },
			children: [{ type: "text", value: source }],
		},
	],
});

const makeLinkParagraph = (url: string): Element => ({
	type: "element",
	tagName: "p",
	properties: {},
	children: [
		{
			type: "element",
			tagName: "a",
			properties: { href: url },
			children: [{ type: "text", value: url }],
		},
	],
});

const rescueElement = (child: Element): Element | undefined => {
	if (child.tagName === "iframe") {
		const mermaid = extractMermaidFromIframe(child);
		if (mermaid) {
			return makeMermaidPre(mermaid);
		}
		const cardUrl = extractLinkCardFromIframe(child);
		return cardUrl ? makeLinkParagraph(cardUrl) : undefined;
	}
	if (
		(child.tagName === "div" || child.tagName === "section") &&
		classList(child).some((name) => name === "mermaid" || name === "language-mermaid")
	) {
		const source = textOf(child).trim();
		if (source.length > 0 && MERMAID_START.test(source)) {
			return makeMermaidPre(source);
		}
	}
	return undefined;
};

/**
 * Replaces Mermaid and link-card embeds with native `<pre>` / `<a>` elements, in place.
 */
export const rescueStructuredEmbeds = (tree: Hast): void => {
	const visit = (node: Hast): void => {
		if (!("children" in node)) {
			return;
		}
		const children = (node as Parent).children as ElementContent[];
		for (let index = 0; index < children.length; index++) {
			const child = children[index];
			if (!isElement(child)) {
				continue;
			}
			const rescued = rescueElement(child);
			if (rescued) {
				children[index] = rescued;
			} else if (child.tagName !== "iframe") {
				visit(child);
			}
		}
	};
	visit(tree);
};
