import { describe, expect, it } from "vitest";
import { MetricsCollector, findElement } from "../../utils/hast-fast";
import { parseHtml } from "../../utils/parse-html";
import { segmentBlocks } from "./blocks";
import { stripNonContent } from "./sanitize";
import {
	V4_EXTRA_FEATURE_COUNT,
	V4_EXTRA_FEATURE_NAMES,
	domTreeGroups,
	extractPageSignals,
	v4BlockFeatures,
} from "./v4-signals";

const col = (name: (typeof V4_EXTRA_FEATURE_NAMES)[number]) => V4_EXTRA_FEATURE_NAMES.indexOf(name);

describe("v4 pure-HAST signals", () => {
	it("extracts JSON-LD product/breadcrumb/price anchors, <style> hidden rules, href clusters, duplicates and DOM tree groups", () => {
		const html = `
			<html>
				<head>
					<meta name="description" content="Ultra light running shoes designed for marathon training.">
					<style>
						.secret-modal { display: none; }
						@media (max-width: 600px) { .desktop-only-keep { display: none; } }
					</style>
					<script type="application/ld+json">
					{
						"@context": "https://schema.org",
						"@graph": [
							{"@type": "Product", "name": "AeroRun", "offers": {"price": "129.99"}},
							{"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "name": "Shoes"}]}
						]
					}
					</script>
				</head>
				<body>
					<nav><a href="/login">Login</a><a href="/cart">Cart</a></nav>
					<div class="crumb">Shoes</div>
					<div class="secret-modal"><p>Subscribe to our popup newsletter today!</p></div>
					<main class="desktop-only-keep">
						<p>Ultra light running shoes designed for marathon training and comfort.</p>
						<p>Price: $129.99 in stock</p>
						<p>Repeated promotional line shown twice on page.</p>
						<p>Repeated promotional line shown twice on page.</p>
						<div class="grid">
							<div class="card"><a href="/products/shoe-1">Shoe 1</a></div>
							<div class="card"><a href="/products/shoe-2">Shoe 2</a></div>
							<div class="card"><a href="/products/shoe-3">Shoe 3</a></div>
						</div>
					</main>
				</body>
			</html>
		`;
		const tree = parseHtml(html, { fragment: true });
		const signals = extractPageSignals(tree, "https://shop.test/products/aerorun");
		expect(signals.schemaProduct).toBe(1);
		expect(signals.hiddenClasses.has("secret-modal")).toBe(true);
		expect(signals.hiddenClasses.has("desktop-only-keep")).toBe(false);

		const body = findElement(tree, (e) => e.tagName === "body") ?? tree;
		stripNonContent(body);
		const blocks = segmentBlocks(body);
		const feats = v4BlockFeatures(blocks, signals, new MetricsCollector());
		const groups = domTreeGroups(blocks);

		const at = (needle: string) => blocks.findIndex((b) => b.text.includes(needle));
		const get = (idx: number, name: (typeof V4_EXTRA_FEATURE_NAMES)[number]) =>
			feats[idx * V4_EXTRA_FEATURE_COUNT + col(name)];

		expect(get(at("Login"), "href_chromeRatio")).toBeGreaterThan(0.9);
		expect(get(at("Shoes"), "sd_inBreadcrumb")).toBe(1);
		expect(get(at("popup newsletter"), "css_hidden")).toBe(1);
		expect(get(at("marathon training"), "css_hidden")).toBe(0);
		expect(get(at("marathon training"), "sd_descDice")).toBeGreaterThan(0.5);
		expect(get(at("129.99"), "sd_priceMatch")).toBe(1);

		const dupIndices = blocks.map((b, i) => (b.text.includes("Repeated promotional") ? i : -1)).filter((i) => i >= 0);
		expect(dupIndices.length).toBe(2);
		expect(get(dupIndices[0], "dup_isRepeat")).toBe(0);
		expect(get(dupIndices[1], "dup_isRepeat")).toBe(1);

		const c1 = at("Shoe 1");
		const c2 = at("Shoe 2");
		const c3 = at("Shoe 3");
		expect(get(c1, "href_sameDirLogCount")).toBeGreaterThan(0.5);
		expect(groups.sib[c1]).toBeGreaterThanOrEqual(0);
		expect(groups.sib[c1]).toBe(groups.sib[c2]);
		expect(groups.sib[c2]).toBe(groups.sib[c3]);
	});

	it("scans pathological nested and unclosed @media CSS in linear time", () => {
		const nested = `@media (max-width: 768px) { ${".a{color:red}".repeat(2000)} ${"{ .b { display:none; }".repeat(
			50,
		)} .real-hidden { display: none; }`;
		const start = Date.now();
		const signals = extractPageSignals(
			parseHtml(`<style>${nested}</style><style>.ok-hidden{display:none}</style>`, { fragment: true }),
		);
		expect(Date.now() - start).toBeLessThan(200);
		expect(signals.hiddenClasses.has("ok-hidden")).toBe(true);
		expect(signals.hiddenClasses.has("b")).toBe(false);
	});
});
