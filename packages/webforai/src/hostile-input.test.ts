import type { Element, ElementContent, Root } from "hast";
import { describe, expect, it } from "vitest";

import { presetExtractors } from "./extractors";
import { htmlToMarkdown } from "./html-to-markdown";
import { htmlToMdast } from "./html-to-mdast";
import { htmlToMarkdown as liteHtmlToMarkdown } from "./lite";

/** Every entry point's mode, as a caller would run it on untrusted HTML or HAST. */
const modes = (): Record<string, (input: string | Root) => string> => {
	const agent = presetExtractors("agent");
	return {
		reader: (input) => htmlToMarkdown(input),
		agent: (input) => htmlToMarkdown(input, { extractors: agent }),
		lite: (input) => liteHtmlToMarkdown(input),
		none: (input) => htmlToMarkdown(input, { extractors: false }),
	};
};

/** Names that a plain-object lookup table would answer from `Object.prototype`. */
const PROTOTYPE_KEYS = [...Object.getOwnPropertyNames(Object.prototype), "prototype"];

describe("names that collide with Object.prototype", () => {
	const html = (name: string): string[] => [
		`<${name}>b</${name}>`,
		`<div><${name}>b</${name}></div>`,
		`<table><${name}>x</${name}></table>`,
		`<table><tr><td><${name}>x</td></tr></table>`,
		`<dl><${name}>x</dl>`,
		`<ul><li><${name}>x</ul>`,
		`<math><${name}>x</${name}></math>`,
		`<math><mrow><${name}>1</${name}></mrow></math>`,
		`<svg><${name}>x</${name}></svg>`,
		`<p ${name}="1">a</p>`,
		`<math ${name}="1"><mi ${name}="2">x</mi><mo>${name}</mo></math>`,
		`<math><mtable ${name}="1"><mtr><mtd><mi mathvariant="${name}">x</mi></mtd></mtr></mtable></math>`,
		`<p title="&${name};">a&${name};b</p>`,
	];

	it("convert as unknown elements and attributes in every mode", () => {
		const convert = modes();
		for (const name of PROTOTYPE_KEYS) {
			for (const source of html(name)) {
				for (const [mode, run] of Object.entries(convert)) {
					expect(() => run(source), `${mode}: ${source}`).not.toThrow();
				}
			}
		}
	});

	it("keep the text of an unknown element named constructor", () => {
		expect(liteHtmlToMarkdown("<constructor>b</constructor>").trim()).toBe("b");
		expect(htmlToMarkdown("<div><constructor>b</constructor></div>", { extractors: false }).trim()).toBe("b");
		// MathML converts an unknown element the same whatever its name.
		expect(htmlToMarkdown("<math><constructor>x</constructor><mi>y</mi></math>", { extractors: false })).toBe(
			htmlToMarkdown("<math><unknown>x</unknown><mi>y</mi></math>", { extractors: false }),
		);
	});

	it("convert HAST whose tag and property names are prototype keys", () => {
		const convert = modes();
		for (const name of [...PROTOTYPE_KEYS, "__proto__"]) {
			const element = (tagName: string, children: ElementContent[] = []): Element => ({
				type: "element",
				tagName,
				// A computed key: `{ __proto__: … }` would set the prototype instead of a property.
				properties: { [name]: "1" },
				children,
			});
			const text = { type: "text" as const, value: "x" };
			const trees = (): Root[] => [
				{ type: "root", children: [element(name, [text])] },
				{ type: "root", children: [element("p", [text])] },
				{ type: "root", children: [element("math", [element(name, [text]), element("mi", [text])])] },
				{ type: "root", children: [element("table", [element("tr", [element(name, [text])])])] },
			];
			for (const [mode, run] of Object.entries(convert)) {
				for (const tree of trees()) {
					expect(() => run(tree), `${mode}: ${name}`).not.toThrow();
				}
			}
			for (const tree of trees()) {
				expect(() => htmlToMdast(tree), `htmlToMdast: ${name}`).not.toThrow();
			}
		}
	});
});
