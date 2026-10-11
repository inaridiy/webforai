import type { Element, ElementContent, Root, Text } from "hast";
import { h, s } from "hastscript";
import { Parser } from "../vendor/htmlparser2/Parser";

/**
 * HTML → HAST with htmlparser2, as a faster stand-in for parse5 + hast-util-from-parse5.
 *
 * It reproduces what conversion relied on from the parse5 path: fragment semantics (`html`,
 * `head` and `body` vanish, their contents stay in place), element properties built by the same
 * hastscript calls (`h` for HTML, `s` inside SVG), CR and CRLF read as LF, adjacent text merged into one node, the newline
 * right after `<pre>`/`<textarea>`/`<listing>` dropped, bounded nesting (elements deeper than
 * `maxDepth` are unwrapped, line-level ones leaving a newline), and the implied `tbody` parse5
 * puts around rows written directly in a `table`. htmlparser2 is still not a spec parser: there is
 * no foster parenting and no adoption agency, so badly nested markup can produce other trees.
 */

const TRANSPARENT = new Set(["html", "head", "body"]);
/** Table structure the parser ignores outside a table: a stray `<td>` leaves only its contents. */
const TABLE_PARTS = new Set(["caption", "col", "colgroup", "tbody", "thead", "tfoot", "tr", "td", "th"]);
const LEADING_NEWLINE = new Set(["pre", "textarea", "listing"]);
const own = {}.hasOwnProperty;

type Parent = Root | Element;

/**
 * Wraps rows written directly in a table in a `tbody`, as the HTML parser does: a run starts at a
 * `tr` and continues over rows, whitespace and comments until another element.
 */
const insertImpliedTbody = (table: Element): void => {
	const children = table.children;
	if (!children.some((child) => child.type === "element" && child.tagName === "tr")) {
		return;
	}
	const result: ElementContent[] = [];
	let body: Element | undefined;
	for (const child of children) {
		const row = child.type === "element" && child.tagName === "tr";
		const filler = child.type === "comment" || (child.type === "text" && child.value.trim() === "");
		if (row && !body) {
			body = h("tbody") as Element;
			result.push(body);
		}
		if (body && (row || filler)) {
			body.children.push(child);
			continue;
		}
		body = undefined;
		result.push(child);
	}
	table.children = result;
};

/** An element as hast-util-from-parse5 builds it; a template's children go to its inert `content`. */
const buildElement = (name: string, attributes: Record<string, string>, inSvg: boolean): Element => {
	const properties: Record<string, string> = {};
	for (const key in attributes) {
		if (!own.call(Object.prototype, key)) {
			properties[key] = attributes[key] as string;
		}
	}
	const element = (inSvg ? s(name, properties) : h(name, properties)) as Element;
	if (name === "template") {
		element.content = { type: "root", children: [] };
	}
	return element;
};

const appendText = (parent: Parent, value: string): void => {
	const children = parent.children as ElementContent[];
	const last = children[children.length - 1];
	if (last && last.type === "text") {
		(last as Text).value += value;
	} else {
		children.push({ type: "text", value });
	}
};

/** Elements that bound the search for an open `a`, as markers do in the spec's active formatting list. */
const LINK_SCOPE = new Set(["td", "th", "caption", "table", "template", "object", "applet", "marquee", "button"]);

interface OpenTag {
	/** The element built for this tag; undefined for tags that build nothing (transparent, too deep, nested form). */
	node: Element | undefined;
	/** Where the element's children go: the element, or a template's `content`. */
	target: Parent | undefined;
	svg: boolean;
	line: boolean;
	/** Closed early in the tree (an `a` opened inside it); its end tag then changes nothing. */
	detached: boolean;
}

export const parseWithHtmlparser2 = (source: string, maxDepth: number, lineElements: Set<string>): Root => {
	const root: Root = { type: "root", children: [] };
	// One entry per open tag htmlparser2 reports, so every close pops the entry its open pushed.
	const open: OpenTag[] = [];
	const parents: Parent[] = [root];
	let svg = false;
	let dropNewline: Element | undefined;
	const tables: Element[] = [];

	const current = (): Parent => parents[parents.length - 1] as Parent;
	const skip = (line = false): void => {
		open.push({ node: undefined, target: undefined, svg, line, detached: false });
	};
	const isOpen = (entry: OpenTag, tagName: string): boolean =>
		!entry.detached && entry.node !== undefined && entry.node.tagName === tagName;

	/** `<a>` inside an open `<a>`: the parser closes the outer link first, so links never nest. */
	const closeOpenLink = (): void => {
		for (let index = open.length - 1; index >= 0; index--) {
			const entry = open[index] as OpenTag;
			if (entry.node && !entry.detached && LINK_SCOPE.has(entry.node.tagName)) {
				return;
			}
			if (isOpen(entry, "a")) {
				parents.length = parents.lastIndexOf(entry.target as Parent);
				for (let above = index; above < open.length; above++) {
					(open[above] as OpenTag).detached = true;
				}
				return;
			}
		}
	};

	/**
	 * Tags that build no element: the document wrappers, a form inside a form (the parser ignores it
	 * and its contents join the outer form), table parts outside any table, and anything past
	 * `maxDepth` (unwrapped, leaving a newline for line-level elements).
	 */
	const skipsTag = (name: string): boolean => {
		if (
			TRANSPARENT.has(name) ||
			(name === "form" && open.some((entry) => isOpen(entry, "form"))) ||
			(TABLE_PARTS.has(name) && !open.some((entry) => isOpen(entry, "table")))
		) {
			skip();
			return true;
		}
		if (parents.length - 1 >= maxDepth) {
			const line = lineElements.has(name);
			if (line) {
				appendText(current(), "\n");
			}
			skip(line);
			return true;
		}
		return false;
	};

	const parser = new Parser(
		{
			onopentag(name, attributes) {
				dropNewline = undefined;
				if (skipsTag(name)) {
					return;
				}
				if (name === "a") {
					closeOpenLink();
				}
				const inSvg = svg || name === "svg";
				const element = buildElement(name, attributes, inSvg);
				(current().children as ElementContent[]).push(element);
				const target = element.content ?? element;
				if (name === "table") {
					tables.push(element);
				}
				open.push({ node: element, target, svg, line: false, detached: false });
				parents.push(target);
				svg = inSvg && name !== "foreignobject";
				if (LEADING_NEWLINE.has(name)) {
					dropNewline = element;
				}
			},
			ontext(text) {
				let value = text;
				if (dropNewline && current() === dropNewline && dropNewline.children.length === 0 && value.startsWith("\n")) {
					value = value.slice(1);
				}
				dropNewline = undefined;
				if (value) {
					appendText(current(), value);
				}
			},
			onclosetag() {
				dropNewline = undefined;
				const entry = open.pop();
				if (!entry) {
					return;
				}
				svg = entry.svg;
				if (entry.node && !entry.detached) {
					parents.length = parents.lastIndexOf(entry.target as Parent);
				} else if (entry.line) {
					appendText(current(), "\n");
				}
			},
			oncomment(value) {
				dropNewline = undefined;
				(current().children as ElementContent[]).push({ type: "comment", value });
			},
			onprocessinginstruction(name, data) {
				// `<?…>` is a bogus comment in HTML; only the doctype is dropped, as fragment parsing does.
				if (name.toLowerCase() !== "!doctype") {
					dropNewline = undefined;
					(current().children as ElementContent[]).push({ type: "comment", value: data });
				}
			},
		},
		{ decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: false },
	);
	// The HTML input stream normalizes newlines before tokenizing; parse5 does, htmlparser2 does not.
	parser.write(source.includes("\r") ? source.replace(/\r\n?/g, "\n") : source);
	parser.end();
	for (const table of tables) {
		insertImpliedTbody(table);
	}
	return root;
};
