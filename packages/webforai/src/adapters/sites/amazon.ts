/**
 * Amazon product-page adapter.
 *
 * Amazon product pages interleave the actual product data (title, price, availability, feature
 * bullets, A+ description, specifications and customer reviews) with dozens of sponsored
 * carousels, "frequently bought together" rails and promotional banners. Selecting each
 * structured region directly preserves availability, A+ sections and per-review metadata
 * (star rating, title, author, date, helpful count) without carousel noise.
 */

import type { Element, ElementContent, Nodes as Hast, RootContent } from "hast";

import { classList, isElement, pruneInPlace, stringProperty } from "../../utils/hast-fast";
// Built-in selectors run on the internal engine, so `htmlToMarkdown` does not pull in hast-util-select.
import { querySelector as select, querySelectorAll as selectAll } from "../../utils/selector";
import { removeAllBuiltin as removeAll } from "../registry";
import type { SiteAdapter } from "../types";

const AMAZON_RETAIL_HOST =
	/^(?:www\.|smile\.|m\.)?amazon\.(?:com|co\.jp|co\.uk|de|fr|it|es|ca|com\.au|in|com\.br|com\.mx|nl|sg|se|pl|ae|sa)$/;
const AMAZON_PRODUCT_PATH = /\/(?:dp|gp\/product|gp\/aw\/d)\//i;

const SKIP_TEXT_TAGS = new Set(["script", "style", "noscript", "template"]);

const textOf = (node: Hast | undefined): string => {
	if (!node) {
		return "";
	}
	if (node.type === "text") {
		return node.value;
	}
	if (isElement(node) && SKIP_TEXT_TAGS.has(node.tagName)) {
		return "";
	}
	if ("children" in node) {
		return (node.children as Hast[]).map(textOf).join(" ");
	}
	return "";
};

const cleanText = (node: Hast | undefined): string => textOf(node).replace(/\s+/g, " ").trim();

const el = (tagName: string, children: ElementContent[]): Element => ({
	type: "element",
	tagName,
	properties: {},
	children,
});

const txt = (value: string): ElementContent => ({ type: "text", value });

/** Every selector the adapter runs, by what it finds. */
const SELECTORS = {
	reviewRating: '[data-hook="review-star-rating"] .a-icon-alt, [data-hook="cmps-review-star-rating"] .a-icon-alt',
	reviewTitle: '[data-hook="reviewTitle"], [data-hook="review-title"]',
	reviewAuthor: ".a-profile-name",
	reviewDate: '[data-hook="review-date"]',
	reviewVerified: '[data-hook="avp-badge"]',
	reviewHelpful: '[data-hook="helpful-vote-statement"]',
	reviewBody: '[data-hook="review-body"], [data-hook="reviewText"]',
	title: "#productTitle",
	price:
		"#corePriceDisplay_desktop_feature_div .a-price .a-offscreen, #corePrice_feature_div .a-price .a-offscreen, #priceblock_ourprice",
	availability: "#availability",
	rating: "#acrPopover .a-icon-alt, #averageCustomerReviews .a-icon-alt",
	reviewCount: "#acrCustomerReviewText",
	bullets: "#feature-bullets",
	description: "#productDescription, #bookDescription_feature_div",
	aplus: "#aplus_feature_div, #aplus, #aplus3p_feature_div, .aplus-v2",
	specs: "#productDetails_techSpec_section_1, #productDetails_detailBullets_sections1, #detailBullets_feature_div",
	reviews: '[data-hook="review"]',
} as const;

const BULLET_NOISE = ["script", "style", "button", ".a-expander-header", "#seeMoreDetailsLink"];
const SPEC_NOISE = ["script", "style", "button"];

const REVIEW_NOISE = [
	".a-teaser-describedby-collapsed",
	".a-teaser-describedby-expanded",
	".a-expander-prompt",
	".a-expander-header",
	".review-votes",
	".cr-vote",
	".a-button",
	"button",
	"script",
	"style",
	".a-profile-avatar",
	".review-image-tile-section",
];

const APLUS_NOISE = [
	"script",
	"style",
	"button",
	".a-carousel-controls",
	".aplus-module-carousel-controls",
	".apm-tablemodule-atc",
	".a-button",
	"noscript",
];

/** Every selector list the adapter runs, as the internal engine receives it; for parity tests. */
export const AMAZON_SELECTORS: string[] = [
	...Object.values(SELECTORS),
	...[REVIEW_NOISE, APLUS_NOISE, BULLET_NOISE, SPEC_NOISE].map((list) => list.join(", ")),
];

const extractReview = (review: Element): Element[] => {
	const rating = cleanText(select(SELECTORS.reviewRating, review));
	const titleEl = select(SELECTORS.reviewTitle, review);
	const title = cleanText(titleEl);
	const author = cleanText(select(SELECTORS.reviewAuthor, review));
	const date = cleanText(select(SELECTORS.reviewDate, review));
	const verified = cleanText(select(SELECTORS.reviewVerified, review));
	const helpful = cleanText(select(SELECTORS.reviewHelpful, review));

	const bodyEl = select(SELECTORS.reviewBody, review);
	if (bodyEl) {
		removeAll(bodyEl, REVIEW_NOISE);
	}
	// Strip Amazon's "Brief content visible..." screen-reader helper strings.
	const bodyText = cleanText(bodyEl)
		.replace(/(?:Brief|Full) content visible,\s*double tap to read (?:full|brief) content\.?/gi, "")
		.replace(/\s+/g, " ")
		.trim();

	if (!(title || bodyText)) {
		return [];
	}

	const out: Element[] = [];
	if (title) {
		out.push(el("h3", [txt(title)]));
	}
	const metaParts = [rating, author, date, verified, helpful].filter(Boolean);
	if (metaParts.length > 0) {
		out.push(el("p", [el("em", [txt(metaParts.join(" · "))])]));
	}
	if (bodyText) {
		out.push(el("p", [txt(bodyText)]));
	}
	return out;
};

/** Strips hidden/empty utility spans Amazon places inside bullets and A+ descriptions. */
const stripAmazonNoise = (root: Element, selectors: string[]): void => {
	removeAll(root, selectors);
	pruneInPlace(root, (node) => {
		if (!isElement(node)) {
			return true;
		}
		const classes = classList(node);
		if (classes.includes("a-hidden") || classes.includes("aok-hidden")) {
			return false;
		}
		if (stringProperty(node, "aria-hidden") === "true" && node.tagName !== "table") {
			return false;
		}
		return true;
	});
};

export const amazonAdapter: SiteAdapter = {
	id: "amazon",

	matches: ({ url }) => {
		if (!url) {
			return false;
		}
		try {
			const parsed = new URL(url);
			return AMAZON_RETAIL_HOST.test(parsed.hostname.toLowerCase()) && AMAZON_PRODUCT_PATH.test(parsed.pathname);
		} catch {
			return false;
		}
	},

	matchesFingerprint: ({ signature }) =>
		Boolean(signature?.ids.has("productTitle") && (signature.ids.has("dp") || signature.ids.has("ppd"))),

	extract: ({ hast }) => {
		const title = cleanText(select(SELECTORS.title, hast));
		if (!title) {
			return undefined;
		}

		const children: RootContent[] = [el("h1", [txt(title)])];

		// Core summary: price, availability, rating
		const summaryItems: Element[] = [];
		const price = cleanText(select(SELECTORS.price, hast));
		if (price) {
			summaryItems.push(el("li", [txt(`Price: ${price}`)]));
		}
		const availability = cleanText(select(SELECTORS.availability, hast));
		if (availability) {
			summaryItems.push(el("li", [txt(`Availability: ${availability}`)]));
		}
		const rating = cleanText(select(SELECTORS.rating, hast));
		const reviewCount = cleanText(select(SELECTORS.reviewCount, hast));
		if (rating) {
			summaryItems.push(el("li", [txt(`Rating: ${rating}${reviewCount ? ` (${reviewCount})` : ""}`)]));
		}
		if (summaryItems.length > 0) {
			children.push(el("ul", summaryItems));
		}

		let hasBodySection = false;

		// Feature bullets ("About this item")
		const bullets = select(SELECTORS.bullets, hast);
		if (bullets) {
			stripAmazonNoise(bullets, BULLET_NOISE);
			if (cleanText(bullets).length > 10) {
				children.push(bullets);
				hasBodySection = true;
			}
		}

		// Product / book description & A+ content (Amazon ships several #aplus* containers; pick the richest non-empty one)
		const description = select(SELECTORS.description, hast);
		if (description && cleanText(description).length > 20) {
			stripAmazonNoise(description, APLUS_NOISE);
			children.push(el("h2", [txt("Product Description")]));
			children.push(description);
			hasBodySection = true;
		}
		const aplusCandidates = selectAll(SELECTORS.aplus, hast);
		let bestAplus: Element | undefined;
		let bestAplusLen = 40;
		for (const candidate of aplusCandidates) {
			const len = cleanText(candidate).length;
			if (len > bestAplusLen) {
				bestAplus = candidate;
				bestAplusLen = len;
			}
		}
		if (bestAplus) {
			stripAmazonNoise(bestAplus, APLUS_NOISE);
			children.push(el("h2", [txt("From the Manufacturer")]));
			children.push(bestAplus);
			hasBodySection = true;
		}

		// Technical specifications
		const specs = select(SELECTORS.specs, hast);
		if (specs && cleanText(specs).length > 20) {
			stripAmazonNoise(specs, SPEC_NOISE);
			children.push(el("h2", [txt("Product Details")]));
			children.push(specs);
			hasBodySection = true;
		}

		// Customer reviews
		const reviews = selectAll(SELECTORS.reviews, hast);
		const reviewNodes = reviews.flatMap(extractReview);
		if (reviewNodes.length > 0) {
			children.push(el("h2", [txt("Customer Reviews")]));
			children.push(...reviewNodes);
			hasBodySection = true;
		}

		if (!hasBodySection) {
			return undefined;
		}

		return { type: "root", children } satisfies Hast;
	},
};
