import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "../html-to-markdown";

describe("Phase 1A Markdown craftsmanship", () => {
	it("does not escape currency dollar signs when the page has no math", () => {
		const md = htmlToMarkdown("<article><h1>Prices</h1><p>Costs $22 or $500 per unit.</p></article>", {
			extractors: false,
		});
		expect(md).toContain("$22 or $500");
		expect(md).not.toContain("\\$");
	});

	it("still renders math cleanly when math elements exist", () => {
		const md = htmlToMarkdown("<p>Formula <math><mi>x</mi><mo>+</mo><mn>1</mn></math> done.</p>", {
			extractors: false,
		});
		expect(md).toContain("$");
	});

	it("rescues Qiita Mermaid iframes and raw mermaid divs into fenced mermaid blocks", () => {
		const iframeHtml = `<article><h2>Design</h2><iframe src="https://qiita.com/embed-contents/mermaid#abc" data-content='{"data":"graph TD\\n  A --&gt; B"}'></iframe></article>`;
		const md1 = htmlToMarkdown(iframeHtml, { extractors: false });
		expect(md1).toContain("```mermaid");
		expect(md1).toContain("A --> B");

		const divHtml = `<article><div class="mermaid">sequenceDiagram\nAlice->>Bob: Hi</div></article>`;
		const md2 = htmlToMarkdown(divHtml, { extractors: false });
		expect(md2).toContain("```mermaid");
		expect(md2).toContain("Alice->>Bob: Hi");
	});

	it("rescues Zenn link card iframes into real links", () => {
		const html = `<article><p>See below:</p><span class="embed-block zenn-embedded-card"><iframe src="https://embed.zenn.studio/card#123" data-content="https%3A%2F%2Fgithub.com%2Finaridiy%2Fwebforai"></iframe></span></article>`;
		const md = htmlToMarkdown(html, { extractors: false });
		expect(md).toContain("https://github.com/inaridiy/webforai");
	});

	it("reads data-lang from code block wrappers (Qiita code-frame)", () => {
		const html = `<div class="code-frame" data-lang="python"><div class="highlight"><pre><code>print("hi")</code></pre></div></div>`;
		const md = htmlToMarkdown(html, { extractors: false });
		expect(md).toContain("```python\n");
	});

	it("drops tracking pixels, tiny empty-alt avatars, and heading icons while keeping real photos", () => {
		const html = `
			<article>
				<h1><img src="/cmd.png" width="16" height="16" alt="cmd">Title</h1>
				<p><img src="https://sb.scorecardresearch.com/p?c1=2" alt="comscore"></p>
				<p>By <a href="/u"><img src="https://cdn.profile-image.st-hatena.com/users/foo/profile.png" width="16" height="16" alt="" class="hatena-id-icon">id:foo</a></p>
				<p><img src="https://example.com/photo.jpg" width="800" height="600" alt="Main photo"></p>
			</article>
		`;
		const md = htmlToMarkdown(html, { extractors: false });
		expect(md).not.toContain("scorecardresearch");
		expect(md).not.toContain("profile.png");
		expect(md).not.toContain("cmd.png");
		expect(md).toContain("![Main photo](https://example.com/photo.jpg)");
		expect(md).toContain("[id:foo](/u)");
	});

	it("tightens single-paragraph ordered lists", () => {
		const html = "<ol><li><p>First</p></li><li><p>Second</p></li><li><p>Third</p></li></ol>";
		const md = htmlToMarkdown(html, { extractors: false });
		expect(md).toBe("1. First\n2. Second\n3. Third\n");
	});

	it("consolidates consecutive sibling paragraphs linking to the exact same URL", () => {
		const html = `
			<div>
				<p><a href="https://shop.test/p/1"><img src="https://shop.test/1.jpg" alt="Shoe"></a></p>
				<p><a href="https://shop.test/p/1">Running Shoe</a></p>
				<p><a href="https://shop.test/p/1">Brand X</a></p>
				<p><a href="https://shop.test/p/1">$120</a></p>
			</div>
		`;
		const md = htmlToMarkdown(html, { extractors: false });
		expect(md.match(/https:\/\/shop\.test\/p\/1/g)?.length).toBe(1);
		expect(md).toContain("[Running Shoe](https://shop.test/p/1)");
		expect(md).toContain("Brand X");
		expect(md).toContain("$120");
	});

	it("drops duplicate in-page TOC lists and empty headings when extraction runs", () => {
		const html = `
			<html><head><title>Guide</title></head><body><article>
				<h1>Guide</h1>
				<ul>
					<li><a href="#intro">Intro</a></li>
					<li><a href="#setup">Setup</a></li>
					<li><a href="#usage">Usage</a></li>
				</ul>
				<h2 id="intro">Intro</h2>
				<p>This is a detailed introduction paragraph with enough prose to be extracted cleanly as main content.</p>
				<h2 id="setup">Setup</h2>
				<p>Follow these detailed installation steps to configure your environment properly and verify everything works.</p>
				<h2 id="usage">Usage</h2>
				<p>Here are several complete usage examples demonstrating how to run the tool in production workflows.</p>
				<h2 id="empty">Empty Section</h2>
			</article></body></html>
		`;
		const md = htmlToMarkdown(html, { url: "https://example.com/guide" });
		expect(md).not.toContain("[Intro](#intro)");
		expect(md).not.toContain("Empty Section");
		expect(md).toContain("## Setup");
		expect(md).toContain("detailed installation steps");
	});
});
