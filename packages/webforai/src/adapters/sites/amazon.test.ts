import { describe, expect, it } from "vitest";
import { htmlToMarkdownWithMetadata } from "../../html-to-markdown";

describe("deep site adapters (Phase 1B)", () => {
	it("extracts structured Amazon product info, A+ content, and reviews by fingerprint", () => {
		const html = `
			<html><head><title>Mini Drone</title></head><body>
				<div id="dp">
					<span id="productTitle">Test Mini Drone</span>
					<div id="corePriceDisplay_desktop_feature_div"><span class="a-price"><span class="a-offscreen">$49.99</span></span></div>
					<div id="availability"><span>Currently unavailable.</span></div>
					<div id="feature-bullets"><ul><li>Compact foldable frame</li><li>Three rechargeable batteries included</li></ul></div>
					<div id="aplus_feature_div"><h3>One Key Return</h3><p>Press one button to fly the drone back smoothly to the starting point.</p></div>
					<div data-hook="review">
						<span class="a-profile-name">Alice</span>
						<i data-hook="review-star-rating"><span class="a-icon-alt">5 out of 5 stars</span></i>
						<h5 data-hook="reviewTitle">Great beginner drone</h5>
						<span data-hook="review-date">Reviewed on January 1, 2026</span>
						<div data-hook="reviewText">Brief content visible, double tap to read full content. Stable flight indoors and outdoors.</div>
					</div>
				</div>
			</body></html>
		`;
		const res = htmlToMarkdownWithMetadata(html, { url: "https://example.com/" });
		expect(res.extraction?.extractor).toBe("adapter");
		expect(res.markdown).toContain("# Test Mini Drone");
		expect(res.markdown).toContain("$49.99");
		expect(res.markdown).toContain("Currently unavailable.");
		expect(res.markdown).toContain("One Key Return");
		expect(res.markdown).toContain("### Great beginner drone");
		expect(res.markdown).toContain("5 out of 5 stars");
		expect(res.markdown).toContain("Stable flight indoors");
		expect(res.markdown).not.toContain("Brief content visible");
	});

	it("matches GitHub, Qiita, Zenn, and MDN by HTML fingerprint even without a host URL", () => {
		const mdn = `<html><head><meta property="og:site_name" content="MDN Web Docs"></head><body>
			<main id="content" class="layout__content">
				<h1>fetch()</h1>
				<h3 id="return_value">Return value</h3>
				<p>A <a href="/promise"><code>Promise</code></a> that resolves to a <a href="/response"><code>Response</code></a>.</p>
				<p>Additional reference details explaining network request behavior and response headers in detail.</p>
				<mdn-compat-table-lazy>Compat</mdn-compat-table-lazy>
			</main></body></html>`;
		const mdnRes = htmlToMarkdownWithMetadata(mdn, { url: "https://example.com/" });
		expect(mdnRes.extraction?.extractor).toBe("adapter");
		expect(mdnRes.markdown).toContain("Return value");
		expect(mdnRes.markdown).toContain("Promise");

		const zenn = `<html><head><meta property="og:site_name" content="Zenn"></head><body>
			<header><a href="/topics/ai">AI</a></header>
			<div class="znc"><h2>Intro</h2><p>This is a Zenn article body with plenty of useful technical content.</p></div>
		</body></html>`;
		const zennRes = htmlToMarkdownWithMetadata(zenn, { url: "https://example.com/" });
		expect(zennRes.extraction?.extractor).toBe("adapter");
		expect(zennRes.markdown).toContain("Zenn article body");
		expect(zennRes.markdown).not.toContain("/topics/ai");
	});
});
