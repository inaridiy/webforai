import type { Element, Nodes as Hast } from "hast";

import { find, html } from "property-information";

import { classList, isElement, property } from "./hast-fast";

/**
 * A small CSS selector engine for the selectors webforai itself writes (built-in site adapters,
 * handlers). It replaces hast-util-select and its parser on that path, which were about 11 KB of
 * the gzipped bundle. Public APIs that take caller-supplied selectors keep hast-util-select.
 *
 * Supported: type and universal selectors, `#id`, `.class`, attribute selectors (`[a]`, `=`,
 * `~=`, `|=`, `^=`, `$=`, `*=`, quoted or not), descendant and child combinators, selector lists.
 * Anything else throws when the selector is compiled, so an unsupported built-in selector fails
 * loudly at module load rather than matching nothing.
 */

/** `name` is the HAST property name; `attribute` the attribute as written, lower-cased. */
export type AttributeTest = { name: string; attribute: string; op: string; value: string };
export interface Compound {
	tag: string | undefined;
	ids: string[];
	classes: string[];
	attributes: AttributeTest[];
}
/** A complex selector, rightmost compound first, each with the combinator that joins it to the compound on its left. */
export type Complex = Array<{ compound: Compound; combinator: " " | ">" }>;

export interface Selector {
	readonly source: string;
	readonly alternatives: Complex[];
}

/** A CSS identifier without escapes: ASCII letters, digits, `-`, `_` and any non-ASCII character from U+00A0. */
const IDENT = /^-?[_a-zA-Z\u00a0-\uffff][-_a-zA-Z0-9\u00a0-\uffff]*/;

const fail = (source: string, rest: string): never => {
	throw new Error(`Unsupported selector "${source}" at "${rest}"`);
};

const parseAttribute = (source: string, input: string): [AttributeTest, string] => {
	const match = /^\[\s*([-_a-zA-Z0-9:]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([-_a-zA-Z0-9.]+))\s*)?\]/.exec(
		input,
	);
	if (!match) {
		return fail(source, input);
	}
	const [whole, name, op = "", double, single, bare] = match;
	// HAST keys attributes by DOM property name: `class` is `className`, `tabindex` is `tabIndex`.
	const key = find(html, (name as string).toLowerCase()).property;
	return [
		{ name: key, attribute: (name as string).toLowerCase(), op, value: double ?? single ?? bare ?? "" },
		input.slice(whole.length),
	];
};

const parseCompound = (source: string, input: string): [Compound, string] => {
	const compound: Compound = { tag: undefined, ids: [], classes: [], attributes: [] };
	let rest = input;
	const tag = IDENT.exec(rest)?.[0] ?? (rest.startsWith("*") ? "*" : undefined);
	if (tag) {
		compound.tag = tag === "*" ? undefined : tag.toLowerCase();
		rest = rest.slice(tag.length);
	}
	let progressed = tag !== undefined;
	for (;;) {
		const first = rest[0];
		if (first === "#" || first === ".") {
			const name = IDENT.exec(rest.slice(1))?.[0] ?? fail(source, rest);
			(first === "#" ? compound.ids : compound.classes).push(name);
			rest = rest.slice(1 + name.length);
		} else if (first === "[") {
			const [test, after] = parseAttribute(source, rest);
			compound.attributes.push(test);
			rest = after;
		} else {
			break;
		}
		progressed = true;
	}
	return progressed ? [compound, rest] : fail(source, rest);
};

/** Compiles a selector list. Throws on anything outside the supported subset. */
export const compileSelector = (source: string): Selector => {
	const alternatives: Complex[] = [];
	let rest = source.trim();
	let complex: Complex = [];
	let combinator: " " | ">" = " ";
	while (rest.length > 0) {
		const [compound, after] = parseCompound(source, rest);
		complex.unshift({ compound, combinator });
		const separator = /^\s*([>,])\s*|^\s+/.exec(after);
		rest = separator ? after.slice(separator[0].length) : after;
		if ((!separator && rest.length > 0) || (separator?.[1] && rest.length === 0)) {
			// Two compounds without a combinator, or a combinator or comma with nothing after it.
			fail(source, rest);
		}
		if (separator?.[1] === ",") {
			alternatives.push(complex);
			complex = [];
			combinator = " ";
		} else {
			combinator = separator?.[1] === ">" ? ">" : " ";
		}
	}
	if (complex.length === 0) {
		fail(source, rest);
	}
	alternatives.push(complex);
	return { source, alternatives };
};

/** An attribute's value as the selector compares it: token lists joined by spaces. */
const attributeValue = (element: Element, name: string): string | undefined => {
	const raw = property(element, name);
	if (raw === undefined || raw === null || raw === false) {
		return undefined;
	}
	if (Array.isArray(raw)) {
		return raw.join(" ");
	}
	return raw === true ? "" : String(raw);
};

const testAttribute = (element: Element, { name, op, value }: AttributeTest): boolean => {
	const actual = attributeValue(element, name);
	if (actual === undefined) {
		return false;
	}
	switch (op) {
		case "":
			return true;
		case "=":
			return actual === value;
		case "~=":
			return value !== "" && actual.split(/\s+/).includes(value);
		case "|=":
			return actual === value || actual.startsWith(`${value}-`);
		case "^=":
			return value !== "" && actual.startsWith(value);
		case "$=":
			return value !== "" && actual.endsWith(value);
		default:
			return value !== "" && actual.includes(value);
	}
};

const matchesCompound = (element: Element, compound: Compound): boolean => {
	if (compound.tag !== undefined && element.tagName !== compound.tag) {
		return false;
	}
	if (compound.ids.length > 0 && !compound.ids.every((id) => property(element, "id") === id)) {
		return false;
	}
	if (compound.classes.length > 0) {
		const classes = classList(element);
		if (!compound.classes.every((name) => classes.includes(name))) {
			return false;
		}
	}
	return compound.attributes.every((test) => testAttribute(element, test));
};

/** Whether `parts[index…]` matches `element`, whose ancestors (outermost first) are `ancestors[0…depth)`. */
const matchesFrom = (parts: Complex, index: number, element: Element, ancestors: Element[], depth: number): boolean => {
	const part = parts[index] as Complex[number];
	if (!matchesCompound(element, part.compound)) {
		return false;
	}
	if (index === parts.length - 1) {
		return true;
	}
	if (part.combinator === ">") {
		return depth > 0 && matchesFrom(parts, index + 1, ancestors[depth - 1] as Element, ancestors, depth - 1);
	}
	for (let up = depth - 1; up >= 0; up--) {
		if (matchesFrom(parts, index + 1, ancestors[up] as Element, ancestors, up)) {
			return true;
		}
	}
	return false;
};

const matches = (selector: Selector, element: Element, ancestors: Element[]): boolean =>
	selector.alternatives.some((parts) => matchesFrom(parts, 0, element, ancestors, ancestors.length));

/**
 * Every element of `root`'s subtree matching `selector`, in document order, `root` itself included
 * when it is an element, as hast-util-select's `selectAll` does. Ancestors above `root` are not
 * considered, also as there.
 */
export const selectAllWith = (selector: Selector, root: Hast, first = false): Element[] => {
	const found: Element[] = [];
	const ancestors: Element[] = [];
	const stack: Array<{ node: Hast; depth: number }> = [{ node: root, depth: 0 }];
	while (stack.length > 0) {
		const { node, depth } = stack.pop() as { node: Hast; depth: number };
		if (!isElement(node)) {
			if (node.type === "root") {
				for (let index = node.children.length - 1; index >= 0; index--) {
					stack.push({ node: node.children[index] as Hast, depth });
				}
			}
			continue;
		}
		ancestors.length = depth;
		if (matches(selector, node, ancestors)) {
			found.push(node);
			if (first) {
				return found;
			}
		}
		ancestors.push(node);
		for (let index = node.children.length - 1; index >= 0; index--) {
			stack.push({ node: node.children[index] as Hast, depth: depth + 1 });
		}
	}
	return found;
};

/** The first element of `root`'s subtree matching `selector`, in document order. */
export const selectWith = (selector: Selector, root: Hast): Element | undefined =>
	selectAllWith(selector, root, true)[0];

/** Compiled selectors by source text, for callers that pass selector strings around. */
const compiledSelectors = new Map<string, Selector>();

/** {@link compileSelector}, compiled once per distinct source text. */
export const compileCached = (source: string): Selector => {
	let compiled = compiledSelectors.get(source);
	if (!compiled) {
		compiled = compileSelector(source);
		compiledSelectors.set(source, compiled);
	}
	return compiled;
};

/** Every element of `root`'s subtree matching the selector list `source`, in document order. */
export const querySelectorAll = (source: string, root: Hast): Element[] => selectAllWith(compileCached(source), root);

/** The first element of `root`'s subtree matching the selector list `source`, in document order. */
export const querySelector = (source: string, root: Hast): Element | undefined =>
	selectWith(compileCached(source), root);
