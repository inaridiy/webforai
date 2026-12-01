import { describe, expect, it } from "vitest";

import { htmlToMarkdown } from "../html-to-markdown";
import { bestFromSrcset } from "./index";

/** Conversions in this file exercise markup handling, so extraction is switched off. */
const convert = (html: string): string => htmlToMarkdown(html, { extractors: false });

describe("lazily-loaded images", () => {
	it("recovers the URL from data-src when src is absent", () => {
		expect(convert("<img data-src='/real.png' alt='L'>")).toContain("![L](/real.png)");
	});

	it("recovers the URL when src holds an inline placeholder", () => {
		const html = "<img src='data:image/gif;base64,R0lGOD' data-src='/real.png' alt='L'>";
		expect(convert(html)).toContain("![L](/real.png)");
	});

	it("keeps a real src rather than overriding it", () => {
		expect(convert("<img src='/actual.png' data-src='/other.png' alt='A'>")).toContain("![A](/actual.png)");
	});

	it("falls back to the largest srcset candidate", () => {
		expect(convert("<img srcset='/small.png 320w, /large.png 1280w' alt='S'>")).toContain("![S](/large.png)");
	});

	it("no longer emits an empty image URL", () => {
		expect(convert("<img data-src='/real.png' alt='L'>")).not.toContain("![L]()");
	});
});

describe("bestFromSrcset", () => {
	it("prefers the widest width descriptor", () => {
		expect(bestFromSrcset("/a.png 320w, /b.png 1280w, /c.png 640w")).toBe("/b.png");
	});

	it("prefers the highest density descriptor", () => {
		expect(bestFromSrcset("/a.png 1x, /b.png 3x, /c.png 2x")).toBe("/b.png");
	});

	it("handles a bare URL with no descriptor", () => {
		expect(bestFromSrcset("/only.png")).toBe("/only.png");
	});

	it("returns undefined for an empty srcset", () => {
		expect(bestFromSrcset("")).toBeUndefined();
	});
});

describe("rendered maths", () => {
	const katex = `<span class="katex"><span class="katex-mathml"><math><mi>E</mi></math></span><span class="katex-html" aria-hidden="true">E</span></span>`;

	it("emits a KaTeX expression once rather than twice", () => {
		expect(convert(katex).trim()).toBe("$E$");
	});

	it("keeps a MathJax expression from being duplicated", () => {
		const mathjax =
			"<mjx-container><mjx-math>E</mjx-math><mjx-assistive-mml><math><mi>E</mi></math></mjx-assistive-mml></mjx-container>";
		expect(convert(mathjax).trim()).toBe("$E$");
	});

	it.each([
		"<mjx-container><mjx-math>E</mjx-math></mjx-container>",
		"<mjx-container><mjx-math>E</mjx-math><mjx-assistive-mml></mjx-assistive-mml></mjx-container>",
		'<span class="katex"><span class="katex-mathml"></span><span class="katex-html">E</span></span>',
	])("preserves a sole rendered formula when MathML is absent: %s", (html) => {
		expect(convert(html).trim()).toBe("E");
	});

	it("preserves a MediaWiki formula image when there is no MathML alternative", () => {
		const html =
			'<span class="mwe-math-element"><img class="mwe-math-fallback-image-inline" src="/formula.png" alt="E"></span>';
		expect(convert(html)).toContain("![E](/formula.png)");
	});
});

describe("ARIA headings", () => {
	it("promotes role=heading with an explicit level", () => {
		expect(convert("<div role='heading' aria-level='2'>Pseudo</div>").trim()).toBe("## Pseudo");
	});

	it("defaults to level 2 when aria-level is missing", () => {
		expect(convert("<div role='heading'>Pseudo</div>").trim()).toBe("## Pseudo");
	});

	it("clamps out-of-range levels to a valid heading depth", () => {
		expect(convert("<div role='heading' aria-level='9'>Deep</div>").trim()).toBe("###### Deep");
	});

	it("leaves real heading elements alone", () => {
		expect(convert("<h3 role='heading' aria-level='1'>Real</h3>").trim()).toBe("### Real");
	});
});

describe("superscript and subscript", () => {
	it("keeps a superscript distinguishable from the surrounding text", () => {
		expect(convert("<p>x<sup>2</sup></p>").trim()).toBe("x<sup>2</sup>");
	});

	it("keeps a subscript distinguishable", () => {
		expect(convert("<p>H<sub>2</sub>O</p>").trim()).toBe("H<sub>2</sub>O");
	});

	it("no longer flattens an exponent into the text", () => {
		expect(convert("<p>x<sup>2</sup></p>").trim()).not.toBe("x2");
	});

	it("falls back to plain text for long content", () => {
		const long = "a".repeat(40);
		expect(convert(`<p>x<sup>${long}</sup></p>`).trim()).toBe(`x${long}`);
	});
});

describe("definition lists", () => {
	it("pairs each term with its definition", () => {
		const markdown = convert("<dl><dt>Term</dt><dd>Definition</dd></dl>");
		expect(markdown).toContain("**Term**");
		expect(markdown).toContain("Definition");
	});

	it("groups consecutive terms that share one definition", () => {
		const markdown = convert("<dl><dt>A</dt><dt>B</dt><dd>Shared</dd></dl>");
		expect(markdown).toContain("**A, B**");
	});

	it("keeps multiple definitions under one term", () => {
		const markdown = convert("<dl><dt>T</dt><dd>One</dd><dd>Two</dd></dl>");
		expect(markdown).toContain("One");
		expect(markdown).toContain("Two");
	});

	it("looks through the <div> wrappers HTML allows around each group", () => {
		// Regression: a legal page built this way (one div per row) converted to nothing.
		const markdown = convert(
			'<dl><div class="row"><dt>販売事業者</dt><dd>山田太郎</dd></div><div><dt>Email</dt><dd><a href="mailto:a@example.com">a@example.com</a></dd></div></dl>',
		);
		expect(markdown).toContain("**販売事業者**");
		expect(markdown).toContain("山田太郎");
		expect(markdown).toContain("**Email**");
		expect(markdown.indexOf("山田太郎")).toBeLessThan(markdown.indexOf("**Email**"));
	});

	it("keeps the content of a <dl> that has no terms or definitions", () => {
		expect(convert("<dl><p>Loose paragraph</p></dl>")).toContain("Loose paragraph");
	});

	it("survives main-content extraction on a page that is mostly a <div>-grouped <dl>", () => {
		const rows = ["販売事業者", "所在地", "電話番号", "支払方法", "返品・キャンセル"]
			.map(
				(term) =>
					`<div><dt>${term}</dt><dd>${term}についての説明文です。請求があった場合、遅滞なく開示いたします。</dd></div>`,
			)
			.join("");
		const markdown = htmlToMarkdown(
			`<html><body><nav><a href="/">Home</a></nav><main><article><h1>特定商取引法に基づく表記</h1><dl>${rows}</dl></article></main></body></html>`,
		);
		expect(markdown).toContain("**返品・キャンセル**");
		expect(markdown).toContain("支払方法についての説明文です");
	});
});

describe("heading permalinks", () => {
	it("unwraps an MDN self-anchor", () => {
		const html =
			'<h2 id="lexical_scoping" class="heading"><a class="heading-anchor" href="#lexical_scoping">Lexical scoping</a></h2>';
		expect(convert(html).trim()).toBe("## Lexical scoping");
	});

	it("unwraps a docsify hash-route anchor around the whole title", () => {
		const html =
			'<h2 id="initialize" tabindex="-1"><a href="#/quickstart?id=initialize" data-id="initialize" class="anchor"><span>Initialize</span></a></h2>';
		expect(convert(html).trim()).toBe("## Initialize");
	});

	it("keeps a heading link that leads to another page", () => {
		expect(convert('<h2><a href="/guide">Guide</a></h2>').trim()).toBe("## [Guide](/guide)");
	});

	it("keeps an in-page link that covers only part of the heading", () => {
		expect(convert('<h2>See <a href="#setup">setup</a></h2>').trim()).toBe("## See [setup](#setup)");
	});

	it("can be switched off", () => {
		const markdown = htmlToMarkdown('<h2 id="x"><a href="#x">Title</a></h2>', {
			extractors: false,
			normalize: { headingAnchors: false },
		});
		expect(markdown.trim()).toBe("## [Title](#x)");
	});
});

describe("code block language labels", () => {
	/** MDN's `.code-example`: the language printed in a header beside the `<pre>`. */
	const mdn = (label: string, brush: string, code: string) =>
		`<div class="code-example"><div class="example-header"><span class="language-name">${label}</span></div><pre class="brush: ${brush} notranslate"><code>${code}</code></pre></div>`;

	it("moves the label into the fence instead of leaving a stray paragraph", () => {
		const markdown = convert(mdn("js", "js", 'function init() {\n  var name = "Mozilla";\n}\n'));
		expect(markdown).toBe('```js\nfunction init() {\n  var name = "Mozilla";\n}\n```\n');
	});

	it("reads the label when the block declares no language of its own", () => {
		const markdown = convert(
			'<div><div class="header"><span>css</span></div><pre><code>a { color: red; }</code></pre></div>',
		);
		expect(markdown).toBe("```css\na { color: red; }\n```\n");
	});

	it("drops a plain-text label without inventing a language", () => {
		expect(convert(mdn("plain", "plain", "x = y"))).toBe("```\nx = y\n```\n");
	});

	it("prefers the language the block's class declares", () => {
		const markdown = convert('<div><span>js</span><pre><code class="language-ts">let a: number;</code></pre></div>');
		expect(markdown).toBe("```ts\nlet a: number;\n```\n");
	});

	it("keeps a heading that happens to be a language name", () => {
		const markdown = convert('<section><h3>JSON</h3><pre><code>{"a": 1}</code></pre></section>');
		expect(markdown).toContain("### JSON");
	});

	it("keeps text that is not a language name", () => {
		expect(convert("<div><span>Example</span><pre><code>x</code></pre></div>")).toContain("Example");
	});

	it("keeps the label when the wrapper holds more than the label and the code", () => {
		const markdown = convert("<div><span>js</span><p>A note.</p><pre><code>x</code></pre></div>");
		expect(markdown).toContain("js\n");
		expect(markdown).toContain("A note.");
	});
});

describe("repeated images", () => {
	const alt = "Diagram of a tree of three components, MyApp and two MyButton";

	it("keeps one of a light and a dark variant with the same descriptive alt", () => {
		const markdown = convert(
			`<div><img class="light" src="/a-light.png" alt="${alt}"><img class="dark" src="/a-dark.png" alt="${alt}"></div>`,
		);
		expect(markdown).toBe(`![${alt}](/a-light.png)\n`);
	});

	it("keeps one of two copies of the same source, whatever the alt", () => {
		const markdown = convert('<p><img src="/a.png" alt="A"></p><noscript></noscript><p><img src="/a.png" alt=""></p>');
		expect(markdown.match(/a\.png/g)).toHaveLength(1);
	});

	it("keeps images that share a short alt, and repeats separated by text", () => {
		expect(convert('<ul><li><img src="/1.jpg" alt="Shoe"></li><li><img src="/2.jpg" alt="Shoe"></li></ul>')).toContain(
			"2.jpg",
		);
		const markdown = convert('<p><img src="/a.png" alt="A"> first</p><p><img src="/a.png" alt="A"> second</p>');
		expect(markdown.match(/a\.png/g)).toHaveLength(2);
	});
});

describe("images repeated on purpose", () => {
	it("keeps the same mark in each cell of a table row", () => {
		const row =
			'<table><tr><th>Plan</th><th>Free</th><th>Pro</th></tr><tr><td>Sync</td><td><img src="/check.png" alt="yes"></td><td><img src="/check.png" alt="yes"></td></tr></table>';
		expect(convert(row).match(/check\.png/g)).toHaveLength(2);
	});

	it("keeps a row of three or more of the same image", () => {
		const stars = '<p><img src="/star.png" alt=""><img src="/star.png" alt=""><img src="/star.png" alt=""></p>';
		expect(convert(stars).match(/star\.png/g)).toHaveLength(3);
	});
});

describe("heading sign anchors", () => {
	it("removes an in-page anchor that shows only a sign or an icon", () => {
		expect(
			convert('<h2 id="q">Quickstart<a class="headerlink" href="#q" title="Link to this heading">¶</a></h2>'),
		).toBe("## Quickstart\n");
		expect(convert('<h3><a class="anchor" href="#x"><svg></svg></a>Usage</h3>')).toBe("### Usage\n");
	});

	it("keeps a heading's link to another page and a worded in-page link", () => {
		expect(convert('<h2>See <a href="/other">#</a></h2>')).toBe("## See [#](/other)\n");
		expect(convert('<h2>Usage <a href="#details">details</a></h2>')).toBe("## Usage [details](#details)\n");
	});
});

describe("code language on a wrapper", () => {
	it("reads Sphinx's highlight-<language> wrapper", () => {
		expect(
			convert(
				'<div class="highlight-python notranslate"><div class="highlight"><pre><span class="kn">import</span> flask</pre></div></div>',
			),
		).toBe("```python\nimport flask\n```\n");
	});

	it("does not read other sites' highlight-* classes as a language", () => {
		expect(
			convert('<div class="highlight highlight-text-html-basic notranslate"><pre>&lt;p&gt;hi&lt;/p&gt;</pre></div>'),
		).toBe("```\n<p>hi</p>\n```\n");
		expect(convert('<div class="highlight-wrapper"><pre>plain text</pre></div>')).toBe("```\nplain text\n```\n");
	});

	it("leaves the default lexer and a block that names its own language alone", () => {
		expect(
			convert('<div class="highlight-default notranslate"><div class="highlight"><pre>$ flask run</pre></div></div>'),
		).toBe("```\n$ flask run\n```\n");
		expect(convert('<div class="highlight-text"><pre><code class="language-toml">a = 1</code></pre></div>')).toBe(
			"```toml\na = 1\n```\n",
		);
	});
});

describe("note, tip and warning boxes", () => {
	it("quotes a Sphinx admonition under its title", () => {
		expect(
			convert(
				'<div class="admonition warning"><p class="admonition-title">Warning</p><p>Do not expose the debugger.</p></div>',
			),
		).toBe("> **Warning**\n>\n> Do not expose the debugger.\n");
	});

	it("quotes a Docsy alert instead of making its title a heading", () => {
		expect(
			convert(
				'<div class="alert alert-info" role="note"><h4 class="alert-heading">Note:</h4>You need a container runtime.</div>',
			),
		).toBe("> **Note:**\n>\n> You need a container runtime.\n");
	});

	it("leaves a box without a title class alone", () => {
		expect(convert('<div class="alert alert-info"><p>We use cookies.</p></div>')).toBe("We use cookies.\n");
	});
});

describe("wrapper language and decorative image guards", () => {
	it("ignores page-level locale data-lang wrappers and still reads inner Sphinx highlight languages", () => {
		const html =
			'<div data-lang="en"><p>Intro text.</p><div class="highlight-python"><div class="highlight"><pre>x = 1</pre></div></div></div>';
		const md = convert(html);
		expect(md).toContain("```python\nx = 1\n```");
		expect(md).not.toContain("```en");
	});

	it("keeps percentage-width images and converts emoji images to their alt text", () => {
		const html =
			'<p><img src="/photo.jpg" width="30%" alt=""><img src="/tiny-pct.jpg" width="2%" alt="Chart"></p>' +
			'<p>Great release <img class="emoji" src="/emoji/party.png" alt="🎉" width="20"> thanks</p>';
		const md = convert(html);
		expect(md).toContain("![](/photo.jpg)");
		expect(md).toContain("![Chart](/tiny-pct.jpg)");
		expect(md).toContain("Great release 🎉 thanks");
	});
});
