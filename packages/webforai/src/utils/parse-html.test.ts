import { describe, expect, it } from "vitest";

import type { Nodes } from "hast";
import { fromHtml } from "hast-util-from-html";
import { MAX_ELEMENT_DEPTH, parseHtml, stripScriptBodies } from "./parse-html";

/** The tree without source positions, which parse5 adds and the htmlparser2 builder does not. */
const shape = (node: Nodes): unknown => {
	// parse5 also marks every root (a template's content too) with its quirks mode; nothing reads it.
	const {
		position: _position,
		children,
		content,
		...all
	} = node as Nodes & {
		children?: Nodes[];
		content?: Nodes;
		data?: unknown;
	};
	const { data: _data, ...rest } = all.type === "root" ? all : { ...all, data: undefined };
	const kept = all.type === "root" ? rest : all;
	return {
		...kept,
		...(children ? { children: children.map((child) => shape(child)) } : {}),
		...(content ? { content: shape(content) } : {}),
	};
};

/** parse5's fragment tree, what the conversion was built and trained on. */
const reference = (html: string): unknown => shape(fromHtml(html, { fragment: true }));

describe("parseHtml matches parse5 where conversion depends on it", () => {
	const cases: Record<string, string> = {
		"document wrappers vanish, head content stays":
			"<!doctype html><html lang=en><head><title>T</title><meta name=a content=b></head><body class=x><p>Hi</p></body></html>",
		"entities, attributes and class lists":
			'<p class="a  b" data-x-y="1" aria-hidden="true">&amp; &lt;b&gt; &nbsp;&copy;</p><table><tr><td colspan="2"></td></tr></table>',
		"table parts outside a table leave only their contents": "<div><tr><td>cell</td></tr></div>",
		"CRLF and CR read as LF": "<p>one\r\ntwo\rthree</p>",
		"the newline after <pre> is dropped": "<pre>\nfirst\n  second\n</pre><textarea>\nx</textarea>",
		"rows directly in a table get a tbody": "<table>\n<tr><td>a</td></tr>\n<tr><td>b</td></tr>\n</table>",
		"explicit sections keep their own tbody":
			"<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>a</td></tr></tbody></table>",
		"template content stays out of the tree": "<div><template><p>inert</p></template><p>live</p></div>",
		"a link inside a link closes the outer one": '<nav><a href="#">menu <a href="/t">Topics</a> more</a></nav>',
		"a dd or dt closes the open one past an unclosed p": "<dl><dt>a<dd><p>one<dd><p>two<dt>b<dd><p>three</dl>",
		"an li closes the open one past an unclosed p":
			"<ul><li><p>one<li><p>two</ul><ol><li><blockquote><li>nested</blockquote></ol>",
		"a cell or row closes the open one past unclosed content": "<table><tr><td><p>a<td><div>b<tr><td><span>c</table>",
		"block tags close an open p in button scope": "<p><span>a<div>b</div><p><span>c<h2>d</h2>",
		"a nobr inside a nobr closes the outer one": "<code><nobr>a<nobr></nobr>b</nobr></code>",
		"a form inside a form is ignored": '<form action="/a"><input name=a><form action="/b"><input name=b></form></form>',
		"implied end tags of p, li and options": "<p>one<p>two<ul><li>a<li>b</ul><select><option>x<option>y</select>",
		"svg keeps its case-sensitive names":
			'<svg viewBox="0 0 1 1"><linearGradient id=g></linearGradient><foreignObject><p>x</p></foreignObject></svg>',
		"comments and processing instructions": '<p>a<!-- c -->b<?> c<?xml version="1.0"?></p>',
		"void and self-closing elements": "<p>a<br>b<img src=x.png alt=y><div/>c</div></p>",
		"script and style bodies are raw text": "<script>if (a < b) { x = '</p>' }</script><style>p > a {}</style>",
		"CDATA in HTML content is a comment that ends at the first >":
			'<head><![CDATA[ x > y ]]></head><body><div class="page"><p>body</p></div><![CDATA[a]]>b</body>',
		"title and textarea decode entities; script, style and xmp do not":
			"<title>a &amp; b</title><textarea>&lt;p&gt; &amp;amp;</textarea><xmp>&lt;x&gt;</xmp><script>&lt;</script>",
		"CDATA in SVG and MathML is text":
			"<svg><text><![CDATA[a < b]]></text></svg><math><mi><![CDATA[x]]></mi></math><p><![CDATA[c]]>d</p>",
		"end tags of elements closed early close nothing":
			"<p><span>a<div>b</div>c</span></p>d<ul><li><p>one<li>two</p>three</ul><dl><dd><p>a<dd>b</p>c</dl>",
		"end tags of ignored start tags close nothing":
			"<div><td>x<span>y</td>z</div><div><image>x<span>y</image>z</div><div><bgsound>x<span>y</bgsound>z</div>",
		"document wrapper end tags close nothing": "<body><div>x</body>y<html><head></head><body><span>a</html>b",
		"a comment ends at --!> as well as -->":
			"<p>a<!-- foo --!>b</p><p>c</p><!--d--!-->e<!--f--!x-->g<!--h--!--!>i<!--j--!",
		"a comment the input ends in leaves out the dashes read toward its end": "<p>x<!--a--",
		"</script> inside <!-- <script> belongs to the script":
			"<script><!-- <script></script> --></script><p>after</p><script><!--<SCRIPT >x</Script\n>y--></script>z",
		"a self-closing script, style or textarea still starts raw text in HTML, not in SVG or MathML":
			'<script src="a.js"/><p>x</p></script>y<style/><b>a</b></style><textarea/><b>t</b></textarea><svg><script/><text>t</text></svg><math><style/><mi>x</mi></math>',
		"an ordinary commented-out script still ends at </script>":
			"<script><!-- x //--></script><p>a</p><script>a<!--b</script>c<script><!--<scripts>x</script>y",
		"U+0000 is dropped from HTML text and replaced elsewhere, as the spec does":
			'a\0b<pre>a\0b</pre><code>a\0b</code><textarea>a\0b</textarea><title>a\0b</title><script>a\0b</script><style>a\0b</style><svg><text>a\0b</text></svg><math><mi>a\0b</mi><mrow>a\0b</mrow></math><p title="a\0b" a\0b=1>x</p><!--a\0b--><a\0b>x</a\0b><table>a\0b</table>',
		"tag and attribute names that collide with Object.prototype":
			'<constructor constructor="1">b</constructor><div><tostring>x</tostring></div><table><valueof>y</valueof><tr><td><hasownproperty>z</table><dl><constructor>w</dl><math><constructor>v</constructor></math>',
	};
	for (const [name, html] of Object.entries(cases)) {
		it(name, () => {
			expect(shape(parseHtml(html))).toEqual(reference(html));
		});
	}

	it("unwraps elements nested past the depth limit, leaving newlines for line-level ones", () => {
		const html = `${"<div>".repeat(MAX_ELEMENT_DEPTH + 3)}deep${"</div>".repeat(MAX_ELEMENT_DEPTH + 3)}`;
		let node = parseHtml(html) as Nodes;
		let depth = 0;
		while ("children" in node && node.children[0]?.type === "element") {
			node = node.children[0] as Nodes;
			depth++;
		}
		expect(depth).toBe(MAX_ELEMENT_DEPTH);
		expect(JSON.stringify(node)).toContain("deep");
	});
});

describe("stripScriptBodies", () => {
	it("empties script and style bodies and keeps the elements and their attributes", () => {
		expect(
			stripScriptBodies(`<p>a</p><script src="x.js" defer>var big = 1;</script><STYLE media="print">p{}</STYLE>`),
		).toBe(`<p>a</p><script src="x.js" defer></script><STYLE media="print"></STYLE>`);
	});

	it("keeps the scripts conversion reads: JSON-LD, YouTube's player response, bot challenges", () => {
		const kept = [
			`<script type="application/ld+json">{"@type":"Article"}</script>`,
			"<script>var ytInitialPlayerResponse = {};</script>",
			"<script>window._cf_chl_opt = {};</script>",
		];
		for (const html of kept) {
			expect(stripScriptBodies(html)).toBe(html);
		}
	});

	it("reads quoted attribute values whole, even when they contain `>`", () => {
		const html = `<li><style data-mw='{"wt":"&lt;code>.md&lt;/code>"}'>.a{}</style><span>RFC</span></li>`;
		expect(stripScriptBodies(html)).toBe(
			`<li><style data-mw='{"wt":"&lt;code>.md&lt;/code>"}'></style><span>RFC</span></li>`,
		);
	});

	it("leaves comments and unclosed elements alone, as the HTML tokenizer reads them", () => {
		const commented = "<!-- <script> --><p>kept</p><script>x</script>";
		expect(stripScriptBodies(commented)).toBe("<!-- <script> --><p>kept</p><script></script>");
		expect(stripScriptBodies("<p>a</p><script>never closed")).toBe("<p>a</p><script>never closed");
	});

	it("ends a script where the tokenizer does, past </script> inside <!-- <script>", () => {
		expect(stripScriptBodies("<script><!-- <script></script> --></script><p>after</p>")).toBe(
			"<script></script><p>after</p>",
		);
		expect(stripScriptBodies("<script><!-- x //--></script><p>a</p>")).toBe("<script></script><p>a</p>");
	});

	it("ends a comment at --!> too", () => {
		expect(stripScriptBodies("<!-- x --!><script>y</script><p>z</p>")).toBe("<!-- x --!><script></script><p>z</p>");
	});

	it("stays linear on hostile input", () => {
		const started = performance.now();
		stripScriptBodies(`<script><!--<script>${"</script>".repeat(50_000)}`);
		stripScriptBodies("<script a='".repeat(50_000));
		stripScriptBodies("<style>x".repeat(50_000));
		stripScriptBodies(`<script>${"</scrip".repeat(100_000)}</script>`.repeat(10));
		expect(performance.now() - started).toBeLessThan(1_000);
	});
});
