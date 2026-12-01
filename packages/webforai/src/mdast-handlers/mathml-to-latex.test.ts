import type { Element } from "hast";
import { toHtml } from "hast-util-to-html";
import { MathMLToLaTeX } from "mathml-to-latex";
import { describe, expect, it } from "vitest";

import { findElement } from "../utils/hast-fast";
import { parseHtml } from "../utils/parse-html";
import { mathmlToLatex } from "./mathml-to-latex";

/** What webforai did before: serialize the formula and let mathml-to-latex parse it as XML. */
const reference = (math: Element): string => MathMLToLaTeX.convert(toHtml(math));

const mathOf = (html: string): Element => {
	const math = findElement(parseHtml(html), (element) => element.tagName === "math");
	if (!math) {
		throw new Error("no <math> in sample");
	}
	return math;
};

const SAMPLES: Record<string, string> = {
	"fraction and square root":
		"<math><mfrac><mrow><mo>-</mo><mi>b</mi><mo>±</mo><msqrt><msup><mi>b</mi><mn>2</mn></msup><mo>-</mo><mn>4</mn><mi>a</mi><mi>c</mi></msqrt></mrow><mrow><mn>2</mn><mi>a</mi></mrow></mfrac></math>",
	"root, sub, sup and subsup":
		"<math><mroot><mi>x</mi><mn>3</mn></mroot><msub><mi>a</mi><mi>i</mi></msub><msubsup><mo>∫</mo><mn>0</mn><mn>1</mn></msubsup></math>",
	"sum with under and over":
		"<math><munderover><mo>∑</mo><mrow><mi>k</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover><msup><mi>k</mi><mn>2</mn></msup></math>",
	"matrix in fences":
		"<math><mrow><mo>(</mo><mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>0</mn></mtd></mtr><mtr><mtd><mn>0</mn></mtd><mtd><mn>1</mn></mtd></mtr></mtable><mo>)</mo></mrow></math>",
	"MathJax-style markup with newlines and indentation": `<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">
  <mrow>
    <mi>E</mi>
    <mo>=</mo>
    <mi>m</mi>
    <msup>
      <mi>c</mi>
      <mn>2</mn>
    </msup>
  </mrow>
</math>`,
	"text, spacing and variants":
		'<math><mtext>if </mtext><mi mathvariant="bold">x</mi><mspace width="1em"></mspace><mi mathvariant="double-struck">R</mi><mtext>\n otherwise\n</mtext></math>',
	"entities and invisible operators":
		"<math><mi>f</mi><mo>&#x2061;</mo><mo>(</mo><mi>x</mi><mo>)</mo><mo>&InvisibleTimes;</mo><mi>&alpha;</mi><mo>&lt;</mo><mi>&infin;</mi></math>",
	"accents over and under":
		'<math><mover><mi>x</mi><mo>^</mo></mover><munder><mi>y</mi><mo>_</mo></munder><mover accent="true"><mi>v</mi><mo>→</mo></mover></math>',
	"enclose, phantom and stretchy operators":
		'<math><menclose notation="box"><mi>z</mi></menclose><mphantom><mi>w</mi></mphantom><mo stretchy="false">|</mo><mi>q</mi><mo stretchy="false">|</mo></math>',
	multiscripts:
		"<math><mmultiscripts><mi>X</mi><mi>a</mi><mi>b</mi><mprescripts></mprescripts><mi>c</mi><mi>d</mi></mmultiscripts></math>",
	"comments and styles":
		'<math><mstyle displaystyle="true"><!-- note --><mi>a</mi><mo>+</mo><mi>b</mi></mstyle></math>',
	"aligned equations":
		'<math><mtable columnalign="right left"><mtr><mtd><mi>x</mi></mtd><mtd><mo>=</mo><mn>1</mn></mtd></mtr><mtr><mtd><mi>y</mi></mtd><mtd><mo>=</mo><mn>2</mn></mtd></mtr></mtable></math>',
	"semantics without a TeX annotation":
		'<math><semantics><mrow><mi>a</mi><mo>+</mo><mn>1</mn></mrow><annotation encoding="text/plain">a+1</annotation></semantics></math>',
	"class and id attributes": '<math class="MathML-Unit" id="m1"><mi class="a b">x</mi><mn data-x="1">2</mn></math>',
	"linear system with a brace":
		"<math><mrow><mo>{</mo><mtable><mtr><mtd><mi>x</mi><mo>+</mo><mi>y</mi><mo>=</mo><mn>1</mn></mtd></mtr><mtr><mtd><mi>x</mi><mo>-</mo><mi>y</mi><mo>=</mo><mn>0</mn></mtd></mtr></mtable></mrow></math>",
};

describe("mathmlToLatex matches mathml-to-latex on its serialized input", () => {
	for (const [name, html] of Object.entries(SAMPLES)) {
		it(name, () => {
			const math = mathOf(html);
			expect(mathmlToLatex(math)).toBe(reference(math));
		});
	}

	it("keeps mfenced's open delimiter, which the HTML round trip lost", () => {
		// `open` is a boolean attribute in HTML, so `toHtml` wrote `open` without its value and the
		// XML parser dropped it: the reference opens with the default `(`.
		const math = mathOf('<math><mfenced open="[" close="]" separators=";"><mi>a</mi><mi>b</mi></mfenced></math>');
		expect(reference(math)).toBe("\\left(a;b\\right]");
		expect(mathmlToLatex(math)).toBe("\\left[a;b\\right]");
	});
});

describe("mathmlToLatex with names that collide with Object.prototype", () => {
	it("converts unknown elements named constructor, toString or valueOf like any unknown element", () => {
		for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty"]) {
			const math = mathOf(`<math><mrow><${name}>x</${name}><mi>y</mi></mrow></math>`);
			expect(mathmlToLatex(math), name).toBe(
				mathmlToLatex(mathOf("<math><mrow><unknown>x</unknown><mi>y</mi></mrow></math>")),
			);
		}
	});

	it("reads properties named constructor or __proto__ as plain attributes", () => {
		// A computed key: a literal `__proto__` key would set the prototype instead of a property.
		const proto = "__proto__";
		const math: Element = {
			type: "element",
			tagName: "math",
			properties: { constructor: "1", [proto]: "2" },
			children: [
				{
					type: "element",
					tagName: "mtable",
					properties: { constructor: "1" },
					children: [
						{
							type: "element",
							tagName: "mtr",
							properties: {},
							children: [
								{
									type: "element",
									tagName: "mtd",
									properties: {},
									children: [
										{
											type: "element",
											tagName: "mi",
											properties: { toString: "x" },
											children: [{ type: "text", value: "a" }],
										},
									],
								},
							],
						},
					],
				},
			],
		};
		expect(mathmlToLatex(math)).toBe("\\begin{matrix}a\\end{matrix}");
	});
});
