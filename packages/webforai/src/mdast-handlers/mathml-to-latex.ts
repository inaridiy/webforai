import { stringify as commas } from "comma-separated-tokens";
import type { Element, ElementContent } from "hast";
import { find, html } from "property-information";
import { stringify as spaces } from "space-separated-tokens";

import { convertTreeToLatex } from "../vendor/mathml-to-latex/index";

/** mathml-to-latex's element tree: what its XML stage built from a parsed `<math>` element. */
interface MathMLElement {
	name: string;
	attributes: Record<string, string>;
	value: string;
	children: MathMLElement[];
}

/**
 * The library cleaned the markup before parsing it: line breaks out, and MS Word's `mml:` prefixes.
 * Applied to tag names, attribute values and text, which is everything those regexes reached.
 */
const clean = (value: string): string => value.replace(/\n|\r\n|\r/g, "").replace(/mml:/g, "");

/**
 * An element's attributes as `hast-util-to-html` wrote them and the XML parser read them back:
 * DOM property names become attribute names, lists are joined, and boolean attributes (written
 * without a value, which XML rejects) are dropped, as the library's error handler dropped them.
 */
const attributesOf = (element: Element): Record<string, string> => {
	let attributes: Record<string, string> = {};
	for (const [key, raw] of Object.entries(element.properties ?? {})) {
		if (raw === null || raw === undefined || raw === false || raw === true || Number.isNaN(raw)) {
			continue;
		}
		// `find` answers keys such as `constructor` from `Object.prototype` (no info at all); the
		// attribute name is then the key itself.
		const info = (find(html, key) as ReturnType<typeof find> | undefined) ?? { attribute: key, commaSeparated: false };
		const value = Array.isArray(raw)
			? (info.commaSeparated ? commas : spaces)(raw.map(String), { padLeft: true })
			: String(raw);
		const name = info.attribute;
		// The library folds attributes in reverse (`Object.assign({ [name]: value }, acc)`).
		attributes = { [name]: value === name ? "" : clean(value), ...attributes };
	}
	return attributes;
};

const textOf = (children: ElementContent[]): string => {
	let text = "";
	for (const child of children) {
		if (child.type === "text") {
			text += child.value;
		} else if (child.type === "element") {
			text += textOf(child.children);
		}
	}
	return text;
};

/** Builds the library's tree from HAST iteratively, as its own adapter did from the DOM. */
const toMathMLElement = (root: Element): MathMLElement => {
	const build = (element: Element): MathMLElement => {
		// Comments made an element "have element children" in the DOM, as any non-text node did.
		const nested = element.children.some((child) => child.type !== "text");
		return {
			name: clean(element.tagName),
			attributes: attributesOf(element),
			value: nested ? "" : clean(textOf(element.children)),
			children: [],
		};
	};
	const top = build(root);
	const stack: [Element, MathMLElement][] = [[root, top]];
	while (stack.length > 0) {
		const [element, node] = stack.pop() as [Element, MathMLElement];
		if (node.value !== "" || !element.children.some((child) => child.type !== "text")) {
			continue;
		}
		for (const child of element.children) {
			if (child.type === "element") {
				const converted = build(child);
				node.children.push(converted);
				stack.push([child, converted]);
			}
		}
	}
	return top;
};

/** Every `<math>` element in `node`'s subtree, itself included, in document order. */
const mathElements = (node: Element): Element[] => {
	const found: Element[] = [];
	const stack: Element[] = [node];
	while (stack.length > 0) {
		const element = stack.pop() as Element;
		if (element.tagName === "math") {
			found.push(element);
		}
		for (let index = element.children.length - 1; index >= 0; index--) {
			const child = element.children[index];
			if (child?.type === "element") {
				stack.push(child);
			}
		}
	}
	return found;
};

/**
 * MathML (as HAST) to LaTeX with mathml-to-latex's converters, without serializing the formula to
 * HTML and parsing it back as XML: the same output as `MathMLToLaTeX.convert(toHtml(node))`.
 */
export const mathmlToLatex = (node: Element): string =>
	mathElements(node)
		.map((element) => convertTreeToLatex(toMathMLElement(element)) as string)
		.join("")
		.trim();
