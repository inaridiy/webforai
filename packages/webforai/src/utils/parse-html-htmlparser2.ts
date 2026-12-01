import type { Element, ElementContent, Root, Text } from "hast";
import { h, s } from "hastscript";
import { Parser } from "../vendor/htmlparser2/Parser";

/**
 * HTML → HAST with htmlparser2, as a faster stand-in for parse5 + hast-util-from-parse5.
 *
 * It reproduces what conversion relied on from the parse5 path: fragment semantics (`html`,
 * `head` and `body` vanish, their contents stay in place), element properties built by the same
 * hastscript calls (`h` for HTML, `s` inside SVG), CR and CRLF read as LF, adjacent text merged into
 * one node, the newline right after `<pre>`/`<textarea>`/`<listing>` dropped, U+0000 dropped or
 * replaced, bounded nesting (elements deeper than `maxDepth` are unwrapped, line-level ones leaving
 * a newline), the implied `tbody` and `tr` parse5 puts around rows and cells written directly in a
 * table, foster parenting of text and non-table elements met in table context (moved before the
 * table), and the implied end tags the spec generates beyond the innermost element (a new `li`,
 * `dd`, `td` or `tr` closes the open one past an unclosed `p`; block tags close an open `p`; links
 * and `nobr` do not nest), whose elements' own end tags then close nothing.
 *
 * Not reproduced: the adoption agency's reopening of formatting elements (`<p><b>x<div>y` leaves
 * `y` outside the `b`), and the raw text content of `iframe`, `noembed`, `noframes` and
 * `plaintext`, which the tokenizer reads as markup (only `script`, `style`, `xmp`, `title` and
 * `textarea` are raw text or RCDATA to it). The tests compare trees with parse5 case by case.
 */

const TRANSPARENT = new Set(["html", "head", "body"]);
/** Table structure the parser ignores outside a table: a stray `<td>` leaves only its contents. */
const TABLE_PARTS = new Set(["caption", "col", "colgroup", "tbody", "thead", "tfoot", "tr", "td", "th"]);
const LEADING_NEWLINE = new Set(["pre", "textarea", "listing"]);
const own = {}.hasOwnProperty;

type Parent = Root | Element;

/**
 * Wraps runs of `kinds` children of `parent` in a new `wrapper` element, as the HTML parser does for
 * rows directly in a table (`tbody`) and cells directly in a table or section (`tr`): a run starts
 * at one of `kinds` and continues over them, whitespace and comments until another element.
 */
const wrapRuns = (parent: Element, kinds: Set<string>, wrapper: string): void => {
	const children = parent.children;
	if (!children.some((child) => child.type === "element" && kinds.has(child.tagName))) {
		return;
	}
	const result: ElementContent[] = [];
	let run: Element | undefined;
	for (const child of children) {
		const member = child.type === "element" && kinds.has(child.tagName);
		const filler = child.type === "comment" || (child.type === "text" && child.value.trim() === "");
		if (member && !run) {
			run = h(wrapper) as Element;
			result.push(run);
		}
		if (run && (member || filler)) {
			run.children.push(child);
			continue;
		}
		run = undefined;
		result.push(child);
	}
	parent.children = result;
};

const CELLS = new Set(["td", "th"]);
const ROWS = new Set(["tr"]);
const SECTIONS = new Set(["tbody", "thead", "tfoot"]);
/** Void in the HTML spec but not to htmlparser2, which would make them swallow what follows. */
const EXTRA_VOID = new Set(["bgsound", "image"]);
/** Where a `form` start tag inserts an empty form and continues in the table. */
const TABLE_CONTEXT = new Set(["table", "tbody", "thead", "tfoot", "tr"]);
/** For a table-structure start tag, the open elements it belongs in ("clear the stack back to a table context"). */
const TABLE_CONTEXT_FOR = new Map<string, Set<string>>([
	["tr", new Set(["tbody", "thead", "tfoot", "table"])],
	["td", new Set(["tr", "tbody", "thead", "tfoot", "table"])],
	["th", new Set(["tr", "tbody", "thead", "tfoot", "table"])],
	["tbody", new Set(["table"])],
	["thead", new Set(["table"])],
	["tfoot", new Set(["table"])],
	["caption", new Set(["table"])],
	["colgroup", new Set(["table"])],
	["col", new Set(["colgroup", "table"])],
]);
const CELL_BOUNDARY = new Set(["td", "th", "caption", "template", "html"]);

/** Start tags a table context takes as its own; anything else there is foster-parented before the table. */
const TABLE_CONTENT = new Set([
	"caption",
	"col",
	"colgroup",
	"tbody",
	"thead",
	"tfoot",
	"tr",
	"td",
	"th",
	"table",
	"form",
	"input",
	"script",
	"style",
	"template",
]);

/** A `table` start tag inside one of these nests; anywhere else in a table it closes the open table. */
const NESTED_TABLE_SCOPE = new Set(["td", "th", "caption", "template", "html"]);

/** An element as hast-util-from-parse5 builds it; a template's children go to its inert `content`. */
/** The spec's tokenizer reads U+0000 in tag and attribute names, attribute values and comments as U+FFFD. */
const NUL = /\0/g;
const replaceNul = (value: string): string => (value.includes("\0") ? value.replace(NUL, "\uFFFD") : value);

/** Raw text and RCDATA elements, whose U+0000 the spec's tokenizer replaces rather than the tree builder dropping it. */
const NUL_REPLACED = new Set([
	"script",
	"style",
	"title",
	"textarea",
	"xmp",
	"iframe",
	"noembed",
	"noframes",
	"plaintext",
]);
/** MathML elements whose text follows the HTML rules. */
const MATHML_TEXT = new Set(["mi", "mo", "mn", "ms", "mtext"]);

const buildElement = (name: string, attributes: Record<string, string>, inSvg: boolean): Element => {
	const properties: Record<string, string> = {};
	for (const key in attributes) {
		if (!own.call(Object.prototype, key)) {
			properties[replaceNul(key)] = replaceNul(attributes[key] as string);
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

/** Elements that end the default scope of the spec's tree construction. */
const DEFAULT_SCOPE = ["applet", "caption", "html", "table", "td", "th", "marquee", "object", "template"];
const BUTTON_SCOPE = new Set([...DEFAULT_SCOPE, "button"]);
const TABLE_SCOPE = new Set(["html", "table", "template"]);
const LINK_SCOPE = new Set([...DEFAULT_SCOPE, "button"]);

/** The spec's "special" elements; a search for an open list item stops at any but address, div and p. */
const LIST_ITEM_SCOPE = new Set(
	"applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp".split(
		" ",
	),
);

/** Start tags that close an open `p` in button scope. */
const CLOSES_P = new Set(
	"address article aside blockquote center details dialog dir div dl dd dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li listing main menu nav ol p plaintext pre search section summary table ul xmp".split(
		" ",
	),
);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const P = new Set(["p"]);
const TABLES = new Set(["table"]);

/**
 * What a start tag closes before it opens, where htmlparser2 (which closes only the innermost
 * element) and the spec differ: `[elements it closes, elements that stop the search]`, in order.
 * Tag names are untrusted, so every table keyed by them is a `Map` or a `Set`: a plain object
 * would answer `constructor` or `toString` from `Object.prototype`.
 */
const CLOSES = new Map<string, [Set<string>, Set<string>][]>([
	["a", [[new Set(["a"]), LINK_SCOPE]]],
	["nobr", [[new Set(["nobr"]), new Set(DEFAULT_SCOPE)]]],
	["li", [[new Set(["li"]), LIST_ITEM_SCOPE]]],
	["dd", [[new Set(["dd", "dt"]), LIST_ITEM_SCOPE]]],
	["dt", [[new Set(["dd", "dt"]), LIST_ITEM_SCOPE]]],
	["td", [[new Set(["td", "th"]), TABLE_SCOPE]]],
	["th", [[new Set(["td", "th"]), TABLE_SCOPE]]],
	["tr", [[new Set(["tr"]), TABLE_SCOPE]]],
	["tbody", [[new Set(["tbody", "thead", "tfoot"]), TABLE_SCOPE]]],
	["thead", [[new Set(["tbody", "thead", "tfoot"]), TABLE_SCOPE]]],
	["tfoot", [[new Set(["tbody", "thead", "tfoot"]), TABLE_SCOPE]]],
]);

/** Elements whose end tag is closed through the adoption agency in the spec. */
const FORMATTING = new Set("a b big code em font i nobr s small strike strong tt u".split(" "));
const TABLE_PARTS_END = new Set(["caption", "tbody", "thead", "tfoot", "tr", "td", "th"]);
const DEFAULT_SCOPE_SET = new Set(DEFAULT_SCOPE);
const SPECIAL = new Set([...LIST_ITEM_SCOPE, "address", "div", "p"]);

/** Whether an element named `tag`, open between an end tag's element and the top of the stack, makes the spec ignore the end tag. */
const blocksEndTag = (name: string, tag: string): boolean => {
	if (name === "table") {
		return tag === "template" || tag === "html";
	}
	if (TABLE_PARTS_END.has(name)) {
		return TABLE_SCOPE.has(tag);
	}
	if (FORMATTING.has(name)) {
		return DEFAULT_SCOPE_SET.has(tag);
	}
	if (SPECIAL.has(name)) {
		const boundaries = name === "p" ? BUTTON_SCOPE : DEFAULT_SCOPE_SET;
		return boundaries.has(tag) || (name === "li" && (tag === "ul" || tag === "ol"));
	}
	// Any other end tag closes only past non-special elements.
	return SPECIAL.has(tag);
};

/**
 * Whether an end tag closes its element at `pos` of htmlparser2's stack (outermost first), or the
 * spec ignores it because a boundary lies in between: htmlparser2 alone would close everything up
 * to any matching element, so a stray `</div>` inside a cell would close the whole layout table.
 */
const acceptsEndTag = (name: string, stack: readonly string[], pos: number): boolean => {
	for (let index = pos + 1; index < stack.length; index++) {
		if (blocksEndTag(name, stack[index] as string)) {
			return false;
		}
	}
	return true;
};

interface OpenTag {
	/** The element built for this tag; undefined for a tag that builds nothing (too deep, a form in a form, void). */
	node: Element | undefined;
	/** Where the element's children go: the element, or a template's `content`. */
	target: Parent | undefined;
	svg: boolean;
	line: boolean;
	/** Closed early in the tree by a link or `nobr` rule; its end tag then changes nothing. */
	detached: boolean;
}

export const parseWithHtmlparser2 = (source: string, maxDepth: number, lineElements: Set<string>): Root => {
	const root: Root = { type: "root", children: [] };
	// Entry for entry with htmlparser2's own stack (outermost first), so that every close it reports
	// pops the entry its open pushed: the elements open in the tree, a form inside a form (its end tag
	// then closes nothing, where htmlparser2 would close the outer form and everything in it), and
	// tags past `maxDepth`. Tags that build nothing in the spec (the document wrappers, table parts
	// outside a table, void elements htmlparser2 does not know) and elements the tree closes early
	// are taken out of htmlparser2's stack instead, so their end tags close nothing, as in the spec.
	const open: OpenTag[] = [];
	// The elements open in the tree, outermost first, with their index in `open`: what the spec's
	// rules search. At most `maxDepth` long, since deeper tags build nothing.
	const live: { node: Element; at: number }[] = [];
	const parents: Parent[] = [root];
	// How many forms and tables `open` holds, so that skipping a tag needs no search.
	let openForms = 0;
	let openTables = 0;
	let svg = false;
	let dropNewline: Element | undefined;
	const tables: Element[] = [];
	const sections: Element[] = [];
	// biome-ignore lint/style/useConst: assigned once the handlers that read it are built
	let parser: Parser;

	const current = (): Parent => parents[parents.length - 1] as Parent;
	const count = (node: Element, delta: number): void => {
		if (node.tagName === "form") {
			openForms += delta;
		} else if (node.tagName === "table") {
			openTables += delta;
		}
	};
	/**
	 * For a start tag that leaves nothing open: takes it back out of htmlparser2's stack, or, for a
	 * tag htmlparser2 treats as void (it reports the close at once), pushes an entry for that close.
	 */
	const leaveClosed = (): void => {
		if (parser.openElementCount > open.length) {
			parser.forgetOpenElements(open.length, open.length + 1);
		} else {
			open.push({ node: undefined, target: undefined, svg, line: false, detached: false });
		}
	};

	/**
	 * Text with U+0000 as the spec builds it: dropped in HTML content, U+FFFD in raw text and
	 * RCDATA elements and in SVG and MathML content (outside their HTML integration points).
	 */
	const textNul = (value: string): string => {
		const node = current();
		if (node.type !== "element") {
			return value.replace(NUL, "");
		}
		const foreign = svg
			? node.tagName !== "desc" && node.tagName !== "title"
			: !MATHML_TEXT.has(node.tagName) &&
				parents.some((parent) => parent.type === "element" && parent.tagName === "math");
		return value.replace(NUL, foreign || NUL_REPLACED.has(node.tagName) ? "\uFFFD" : "");
	};

	/** In table context (inside a table but not a cell), where foster-parented content goes: before the table. */
	const fosterSlot = (): { parent: Parent; table: Element } | undefined => {
		const node = current();
		if (node.type !== "element" || !TABLE_CONTEXT.has(node.tagName)) {
			return undefined;
		}
		for (let index = parents.length - 1; index > 0; index--) {
			const candidate = parents[index] as Parent;
			if (candidate.type === "element" && candidate.tagName === "table") {
				return { parent: parents[index - 1] as Parent, table: candidate };
			}
		}
		return undefined;
	};

	/** Inserts `node` before the table it would otherwise have landed in, merging text as the parser does. */
	const insertBeforeTable = (slot: { parent: Parent; table: Element }, node: ElementContent): void => {
		const siblings = slot.parent.children as ElementContent[];
		const at = siblings.lastIndexOf(slot.table);
		const previous = siblings[at - 1];
		if (node.type === "text" && previous?.type === "text") {
			previous.value += node.value;
			return;
		}
		siblings.splice(at, 0, node);
	};

	/**
	 * The index in `live` of the nearest element named in `targets`, or undefined when one of
	 * `boundaries` comes first.
	 */
	const findOpen = (targets: Set<string>, boundaries: Set<string>): number | undefined => {
		for (let index = live.length - 1; index >= 0; index--) {
			const tagName = (live[index] as (typeof live)[number]).node.tagName;
			if (targets.has(tagName)) {
				return index;
			}
			if (boundaries.has(tagName)) {
				return undefined;
			}
		}
		return undefined;
	};

	/**
	 * Closes everything opened after `live[index]`, and that element too when `inclusive`, so their
	 * end tags close nothing. The spec pops these elements off its stack, and so they leave
	 * htmlparser2's, except after the link and `nobr` rules (`detach`): there the spec's adoption
	 * agency keeps the block elements inside the link open where this builder closes them, and
	 * their entries stay to take their end tags, which would otherwise close an outer element.
	 */
	const closeFrom = (index: number, inclusive: boolean, detach = false): void => {
		const first = inclusive ? index : index + 1;
		if (first >= live.length) {
			return;
		}
		const cut = (live[first] as (typeof live)[number]).at;
		svg = (open[cut] as OpenTag).svg;
		for (let above = first; above < live.length; above++) {
			count((live[above] as (typeof live)[number]).node, -1);
		}
		if (detach) {
			for (let above = cut; above < open.length; above++) {
				(open[above] as OpenTag).detached = true;
			}
		} else {
			parser.forgetOpenElements(cut, open.length);
			open.length = cut;
		}
		live.length = first;
		parents.length = first + 1;
	};

	/** Closes the nearest open element named in `targets` and everything inside it, unless a boundary comes first. */
	const closeNearest = (targets: Set<string>, boundaries: Set<string>, detach = false): void => {
		const index = findOpen(targets, boundaries);
		if (index !== undefined) {
			closeFrom(index, true, detach);
		}
	};

	/**
	 * A table-structure tag inside a table (not inside one of its cells) first closes whatever is
	 * open above its table context, such as foster-parented inline elements: `<table><span><tr>`
	 * puts the row in the table, not in the span.
	 */
	const clearToTableContext = (name: string): void => {
		const context = TABLE_CONTEXT_FOR.get(name);
		const index = context ? findOpen(context, CELL_BOUNDARY) : undefined;
		if (index !== undefined) {
			closeFrom(index, false);
		}
	};

	/** The implied end tags a start tag triggers in the spec (an `<a>` in an `<a>`, a `<dd>` past an open `<p>`, …). */
	const closeImplied = (name: string): void => {
		clearToTableContext(name);
		for (const [targets, boundaries] of CLOSES.get(name) ?? []) {
			closeNearest(targets, boundaries, name === "a" || name === "nobr");
		}
		if (CLOSES_P.has(name)) {
			closeNearest(P, BUTTON_SCOPE);
		}
		if (name === "table") {
			closeNearest(TABLES, NESTED_TABLE_SCOPE);
		}
		const top = parents[parents.length - 1];
		if (HEADINGS.has(name) && top?.type === "element" && HEADINGS.has(top.tagName)) {
			closeNearest(HEADINGS, BUTTON_SCOPE);
		}
	};

	/**
	 * Tags that build no element: the document wrappers, a form inside a form (the parser ignores it
	 * and its contents join the outer form), table parts outside any table, and anything past
	 * `maxDepth` (unwrapped, leaving a newline for line-level elements).
	 */
	const skipsTag = (name: string): boolean => {
		if (name === "form" && openForms > 0) {
			open.push({ node: undefined, target: undefined, svg, line: false, detached: false });
			return true;
		}
		if (TRANSPARENT.has(name) || (TABLE_PARTS.has(name) && openTables === 0)) {
			leaveClosed();
			return true;
		}
		if (parents.length - 1 >= maxDepth) {
			const line = lineElements.has(name);
			if (line) {
				appendText(current(), "\n");
			}
			open.push({ node: undefined, target: undefined, svg, line, detached: false });
			return true;
		}
		return false;
	};

	parser = new Parser(
		{
			acceptsEndTag,
			onopentag(rawName, attributes) {
				dropNewline = undefined;
				// `<image>` is an alias of `<img>` in HTML, but a real element inside SVG.
				const name = rawName === "image" && !svg ? "img" : replaceNul(rawName);
				if (skipsTag(name)) {
					return;
				}
				closeImplied(name);
				const inSvg = svg || name === "svg";
				const element = buildElement(name, attributes, inSvg);
				const parent = current();
				const foster = TABLE_CONTENT.has(name) ? undefined : fosterSlot();
				if (foster) {
					insertBeforeTable(foster, element);
				} else {
					(parent.children as ElementContent[]).push(element);
				}
				// Void to the spec, or a form in table context (inserted empty): nothing goes inside, and
				// its end tag closes nothing.
				const empty =
					(EXTRA_VOID.has(rawName) && !svg) ||
					(name === "form" && parent.type === "element" && TABLE_CONTEXT.has(parent.tagName));
				if (empty) {
					leaveClosed();
					return;
				}
				const target = element.content ?? element;
				if (name === "table") {
					tables.push(element);
				} else if (SECTIONS.has(name)) {
					sections.push(element);
				}
				live.push({ node: element, at: open.length });
				open.push({ node: element, target, svg, line: false, detached: false });
				count(element, 1);
				parents.push(target);
				svg = inSvg && name !== "foreignobject";
				if (LEADING_NEWLINE.has(name)) {
					dropNewline = element;
				}
			},
			ontext(text) {
				let value = text.includes("\0") ? textNul(text) : text;
				if (dropNewline && current() === dropNewline && dropNewline.children.length === 0 && value.startsWith("\n")) {
					value = value.slice(1);
				}
				dropNewline = undefined;
				if (!value) {
					return;
				}
				// Text in table context: whitespace stays, anything else is foster-parented before the table.
				const foster = value.trim() === "" ? undefined : fosterSlot();
				if (foster) {
					insertBeforeTable(foster, { type: "text", value });
				} else {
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
					count(entry.node, -1);
					live.pop();
					parents.pop();
				} else if (entry.line) {
					appendText(current(), "\n");
				}
			},
			oncomment(value) {
				dropNewline = undefined;
				(current().children as ElementContent[]).push({ type: "comment", value: replaceNul(value) });
			},
			onprocessinginstruction(name, data) {
				// `<?…>` is a bogus comment in HTML; only the doctype is dropped, as fragment parsing does.
				if (name.toLowerCase() !== "!doctype") {
					dropNewline = undefined;
					(current().children as ElementContent[]).push({ type: "comment", value: replaceNul(data) });
				}
			},
		},
		{ decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: false },
	);
	// The HTML input stream normalizes newlines before tokenizing; parse5 does, htmlparser2 does not.
	parser.write(source.includes("\r") ? source.replace(/\r\n?/g, "\n") : source);
	parser.end();
	for (const section of sections) {
		wrapRuns(section, CELLS, "tr");
	}
	for (const table of tables) {
		wrapRuns(table, CELLS, "tr");
		wrapRuns(table, ROWS, "tbody");
	}
	return root;
};
