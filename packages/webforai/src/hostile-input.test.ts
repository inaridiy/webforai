import type { Element, ElementContent, Root } from "hast";
import { describe, expect, it } from "vitest";

import { presetExtractors } from "./extractors";
import { htmlToMarkdown } from "./html-to-markdown";
import { htmlToMdast } from "./html-to-mdast";
import { htmlToMarkdown as liteHtmlToMarkdown } from "./lite";
import { parseHtml } from "./utils/parse-html";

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

/** Best of three after a warm-up, so one slow moment on a loaded machine does not fail a bound. */
const fastest = (run: () => unknown): number => {
	run();
	let elapsed = Number.POSITIVE_INFINITY;
	for (let attempt = 0; attempt < 3; attempt++) {
		const started = performance.now();
		run();
		elapsed = Math.min(elapsed, performance.now() - started);
	}
	return elapsed;
};

describe("long runs of unclosed or stray tags", () => {
	const n = 50_000;
	/** Each was quadratic somewhere in the parser: from 0.7 to 16 seconds end to end at this size. */
	const payloads: Record<string, string> = {
		"dd and p in a dl": `<dl>${"<dd><p>a".repeat(n)}`,
		"repeated body tags, then paragraphs": `${"<body>".repeat(n)}${"<p>a".repeat(n)}`,
		"alternating h1 and h2": "<h1><h2>".repeat(n),
		"nested noscript": "<noscript>".repeat(n),
		"nested svg": "<svg>".repeat(n),
		"nested math and mrow": "<math><mrow>".repeat(n),
		"nested svg, then its end tags": `${"<svg>".repeat(n)}${"</svg>".repeat(n)}`,
		"stray end tags after closed elements": `<dl>${"<dd><p>a".repeat(n / 2)}${"</zz>".repeat(n / 2)}`,
		"stray end tags under deep nesting": `${"<span>".repeat(n / 2)}${"</zz>".repeat(n / 2)}`,
		"forms in a form": `<form>${"<form><p>a".repeat(n / 2)}`,
	};

	it("parse in linear time", () => {
		for (const [name, html] of Object.entries(payloads)) {
			expect(
				fastest(() => parseHtml(html)),
				name,
			).toBeLessThan(500);
		}
	});

	it("convert with webforai/lite", () => {
		// Past the parser, 50,000 blocks are an ordinary (large) page for the extractor and the
		// Markdown stages; 5.2.0 took 2–4 seconds on the first three.
		for (const [name, html] of Object.entries(payloads)) {
			const started = performance.now();
			expect(() => liteHtmlToMarkdown(html), name).not.toThrow();
			expect(performance.now() - started, name).toBeLessThan(4000);
		}
	}, 120_000);
});

describe("runs of siblings that decide nothing about whitespace", () => {
	const n = 10_000;
	/** Whitespace minification scanned forward from each of them: about 20 seconds for 4,000. */
	const payloads: Record<string, string> = {
		"empty b": `${"<b></b>".repeat(n)}hello`,
		"empty links": `${'<a href="x"></a>'.repeat(n)}hello`,
		"whitespace-only b": `${"<b> </b>".repeat(n)}hello`,
		"empty custom elements": `${"<x-y></x-y>".repeat(n)}hello`,
		"empty labels": `${"<label></label>".repeat(n)}hello`,
		"nested empty inlines": `${"<span><b></b></span>".repeat(n)}hello`,
		"in a paragraph": `<p>${"<b></b>".repeat(n)}hello</p>`,
	};

	it("convert in linear time and keep the text", () => {
		const convert = modes();
		for (const [name, html] of Object.entries(payloads)) {
			for (const mode of ["lite", "none"] as const) {
				const run = convert[mode] as (input: string) => string;
				expect(run(html).trim(), `${mode}: ${name}`).toBe("hello");
				expect(
					fastest(() => run(html)),
					`${mode}: ${name}`,
				).toBeLessThan(150);
			}
		}
	});

	it("keep the space an inline element holds between words", () => {
		expect(liteHtmlToMarkdown("<p>a<b> </b>b</p>").trim()).toBe("a b");
		expect(liteHtmlToMarkdown("<p>a<b></b>b</p>").trim()).toBe("ab");
	});
});

describe("code blocks built to make language guessing backtrack", () => {
	it("convert quickly", () => {
		const blocks = {
			"blank lines": `<p>a</p><pre>x${"\n".repeat(100_000)}y:</pre>`,
			"blank lines with spaces": `<p>a</p><pre>${" \n".repeat(100_000)}x</pre>`,
			"unclosed brackets": `<pre>${"[".repeat(200_000)}</pre>`,
		};
		for (const [name, html] of Object.entries(blocks)) {
			expect(
				fastest(() => liteHtmlToMarkdown(html)),
				name,
			).toBeLessThan(500);
		}
	});
});

describe("U+0000 in the input", () => {
	it("never reaches the Markdown", () => {
		const html =
			"<h1>T\0itle</h1><p>a\0b</p><pre><code>c\0d</code></pre><p title='x\0y'>e</p><table><tr><td>f\0g</td></tr></table>";
		for (const [mode, run] of Object.entries(modes())) {
			const markdown = run(html);
			expect(markdown, mode).not.toContain("\0");
			expect(markdown, mode).toContain("ab");
		}
	});
});

describe("documents that convert to nothing", () => {
	it("give empty Markdown and an empty root", () => {
		for (const html of ["<i></i>", "<b></b>", "<td><i/>", "<p></p><em></em>", ""]) {
			for (const [mode, run] of Object.entries(modes())) {
				expect(run(html).trim(), `${mode}: ${html}`).toBe("");
			}
			expect(htmlToMdast(html, { extractors: false }), html).toEqual({ type: "root", children: [] });
		}
	});
});
