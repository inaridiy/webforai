/**
 * Rich pure-HAST signals for kiwame v4:
 *   1. Structured-data & meta anchoring (JSON-LD, og:type, meta description, price, breadcrumbs)
 *   2. Link destination (`href`) intelligence (TOC fragments, chrome paths, sibling-URL clusters)
 *   3. Lightweight `<style>` static hidden-selector matching (desktop visibility)
 *   4. Page-level text duplication (responsive mobile/desktop duplicates & carousel clones)
 *   5. Image dimension cues (content photos vs small icons/avatars) & page scale
 *   6. DOM tree container & repeated-sibling group IDs for neural tree pooling
 *
 * Everything here is O(N) pure TypeScript with zero DOM or Node dependencies.
 */

import type { Element, Nodes as Hast } from "hast";

import {
	type MetricsCollector,
	classList,
	isElement,
	numericProperty,
	stringProperty,
	walk,
} from "../../utils/hast-fast";
import { type BlockFrame, type TextBlock, ancestorAt } from "./blocks";

const TOKEN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+/gu;
const tokenize = (text: string): string[] => text.normalize("NFKC").toLowerCase().match(TOKEN_RE) ?? [];

export const V4_EXTRA_FEATURE_NAMES = [
	"sd_article",
	"sd_product",
	"sd_listing",
	"sd_forum",
	"sd_faq",
	"sd_recipe",
	"sd_descDice",
	"sd_descCover",
	"sd_descLcaShare",
	"sd_bodyDice",
	"sd_priceMatch",
	"sd_inBreadcrumb",
	"href_fragmentRatio",
	"href_chromeRatio",
	"href_externalRatio",
	"href_sameDirLogCount",
	"href_sameDirShare",
	"href_hasCardLink",
	"href_uniqueRatio",
	"css_hidden",
	"dup_logCount",
	"dup_isRepeat",
	"img_large",
	"img_small",
	"pg_logBlocks",
	"pg_logChars",
] as const;

export const V4_EXTRA_FEATURE_COUNT = V4_EXTRA_FEATURE_NAMES.length;

export interface PageSignals {
	schemaArticle: number;
	schemaProduct: number;
	schemaListing: number;
	schemaForum: number;
	schemaFaq: number;
	schemaRecipe: number;
	descriptionTokens: Set<string>;
	bodyTokens: Set<string>;
	prices: Set<string>;
	breadcrumbs: Set<string>;
	hiddenClasses: Set<string>;
	hiddenIds: Set<string>;
	host: string;
}

const textOf = (node: Hast): string => {
	if (node.type === "text") {
		return node.value;
	}
	if ("children" in node) {
		let out = "";
		for (const child of node.children as Hast[]) {
			out += textOf(child);
		}
		return out;
	}
	return "";
};

const parseHost = (url: string | undefined): string => {
	if (!url) {
		return "";
	}
	try {
		return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
	} catch {
		return "";
	}
};

const normCompact = (value: string): string => value.toLowerCase().replace(/\s+/g, " ").trim();

const recordSchemaType = (rawType: unknown, signals: PageSignals): void => {
	const types = Array.isArray(rawType) ? rawType : [rawType];
	for (const entry of types) {
		if (typeof entry !== "string") {
			continue;
		}
		const t = entry.toLowerCase();
		if (/(?:article|blogposting|newsarticle|report|scholarlyarticle|techarticle)/.test(t)) {
			signals.schemaArticle = 1;
		}
		if (t === "product" || t === "productgroup" || t === "offer") {
			signals.schemaProduct = 1;
		}
		if (/(?:itemlist|collectionpage|searchresultspage|offerlist)/.test(t)) {
			signals.schemaListing = 1;
		}
		if (/(?:discussionforumposting|qapage|question|socialmediaposting)/.test(t)) {
			signals.schemaForum = 1;
		}
		if (t === "faqpage") {
			signals.schemaFaq = 1;
		}
		if (t === "recipe" || t === "howto") {
			signals.schemaRecipe = 1;
		}
	}
};

const addTokensTo = (value: unknown, target: Set<string>, limit: number): void => {
	if (typeof value !== "string" || value.length === 0) {
		return;
	}
	const tokens = tokenize(value.slice(0, limit));
	for (const tok of tokens) {
		target.add(tok);
	}
};

const addPriceValue = (value: unknown, prices: Set<string>): void => {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		prices.add(String(value));
		prices.add(value.toFixed(2));
	} else if (typeof value === "string") {
		const cleaned = value.replace(/[^0-9.,]/g, "").trim();
		if (cleaned.length >= 1 && cleaned.length <= 16) {
			prices.add(cleaned);
			const noCommas = cleaned.replace(/,/g, "");
			if (noCommas) {
				prices.add(noCommas);
			}
		}
	}
};

const extractBreadcrumbs = (items: unknown[], signals: PageSignals): void => {
	for (const entry of items) {
		if (!entry || typeof entry !== "object") {
			continue;
		}
		const rec = entry as Record<string, unknown>;
		const item = rec.item && typeof rec.item === "object" ? (rec.item as Record<string, unknown>) : undefined;
		const name = typeof rec.name === "string" ? rec.name : typeof item?.name === "string" ? item.name : undefined;
		if (!name) {
			continue;
		}
		const norm = normCompact(name);
		if (norm.length >= 2 && norm.length <= 80) {
			signals.breadcrumbs.add(norm);
		}
	}
};

const walkJsonLd = (node: unknown, signals: PageSignals, depth = 0): void => {
	if (!node || depth > 8) {
		return;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			walkJsonLd(item, signals, depth + 1);
		}
		return;
	}
	if (typeof node !== "object") {
		return;
	}
	const obj = node as Record<string, unknown>;
	recordSchemaType(obj["@type"], signals);
	addTokensTo(obj.description, signals.descriptionTokens, 600);
	addTokensTo(obj.articleBody, signals.bodyTokens, 1600);
	addTokensTo(obj.text, signals.bodyTokens, 800);
	addPriceValue(obj.price, signals.prices);
	addPriceValue(obj.lowPrice, signals.prices);

	const rawType = typeof obj["@type"] === "string" ? obj["@type"].toLowerCase() : "";
	if (rawType === "breadcrumblist" && Array.isArray(obj.itemListElement)) {
		extractBreadcrumbs(obj.itemListElement, signals);
	}

	for (const key of ["@graph", "mainEntity", "offers", "hasPart", "acceptedAnswer"]) {
		if (obj[key] !== undefined) {
			walkJsonLd(obj[key], signals, depth + 1);
		}
	}
};

const HIDDEN_DECL_RE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i;
const SIMPLE_CLASS_RE = /^\.([A-Za-z_-][A-Za-z0-9_-]*)$/;
const SIMPLE_ID_RE = /^#([A-Za-z_-][A-Za-z0-9_-]*)$/;

const recordHiddenSelectors = (
	header: string,
	body: string,
	hiddenClasses: Set<string>,
	hiddenIds: Set<string>,
): void => {
	if (header.startsWith("@") || !HIDDEN_DECL_RE.test(body)) {
		return;
	}
	for (const rawSel of header.split(",")) {
		const sel = rawSel.trim();
		if (sel.includes(":") || sel.includes(" ") || sel.includes(">") || sel.includes("+") || sel.includes("[")) {
			continue;
		}
		const cls = SIMPLE_CLASS_RE.exec(sel);
		if (cls) {
			hiddenClasses.add(cls[1]);
			continue;
		}
		const id = SIMPLE_ID_RE.exec(sel);
		if (id) {
			hiddenIds.add(id[1]);
		}
	}
};

const stripCssComments = (css: string): string => {
	if (!css.includes("/*")) {
		return css;
	}
	let out = "";
	let pos = 0;
	while (pos < css.length) {
		const start = css.indexOf("/*", pos);
		if (start < 0) {
			out += css.slice(pos);
			break;
		}
		out += css.slice(pos, start);
		const end = css.indexOf("*/", start + 2);
		if (end < 0) {
			break;
		}
		pos = end + 2;
	}
	return out;
};

/**
 * Strictly O(N) scanner extracting top-level `.class` / `#id` selectors with `display: none` or
 * `visibility: hidden` from `<style>` text while skipping nested `@media`/`@keyframes` blocks.
 */
const parseHiddenCss = (rawCss: string, hiddenClasses: Set<string>, hiddenIds: Set<string>): void => {
	if (rawCss.length === 0 || rawCss.length > 250_000) {
		return;
	}
	const css = stripCssComments(rawCss);
	let depth = 0;
	let tokenStart = 0;
	let header = "";

	for (let i = 0; i < css.length; i++) {
		const ch = css.charCodeAt(i);
		if (ch === 123) {
			if (depth === 0) {
				header = css.slice(tokenStart, i).trim();
				tokenStart = i + 1;
			}
			depth += 1;
		} else if (ch === 125 && depth > 0) {
			depth -= 1;
			if (depth === 0) {
				recordHiddenSelectors(header, css.slice(tokenStart, i), hiddenClasses, hiddenIds);
				tokenStart = i + 1;
			}
		} else if (ch === 59 && depth === 0) {
			tokenStart = i + 1;
		}
	}
};

const handleMetaElement = (node: Element, signals: PageSignals): void => {
	const key = (stringProperty(node, "property") ?? stringProperty(node, "name") ?? "").toLowerCase();
	const content = stringProperty(node, "content") ?? "";
	if (!content) {
		return;
	}
	if (key === "description" || key === "og:description" || key === "twitter:description") {
		addTokensTo(content, signals.descriptionTokens, 500);
	} else if (key === "og:type") {
		const t = content.toLowerCase();
		if (t.includes("article")) {
			signals.schemaArticle = 1;
		} else if (t.includes("product")) {
			signals.schemaProduct = 1;
		}
	} else if (key === "og:url" && !signals.host) {
		signals.host = parseHost(content);
	}
};

const handleScriptElement = (node: Element, signals: PageSignals): void => {
	const type = (stringProperty(node, "type") ?? "").toLowerCase();
	if (!type.includes("ld+json")) {
		return;
	}
	const raw = textOf(node).trim();
	if (raw.length <= 2 || raw.length >= 300_000) {
		return;
	}
	try {
		walkJsonLd(JSON.parse(raw), signals);
	} catch {
		// Ignore malformed JSON-LD.
	}
};

/**
 * Reads page-level metadata, JSON-LD and `<style>` rules BEFORE `stripNonContent` removes them.
 */
export const extractPageSignals = (tree: Hast, url?: string): PageSignals => {
	const signals: PageSignals = {
		schemaArticle: 0,
		schemaProduct: 0,
		schemaListing: 0,
		schemaForum: 0,
		schemaFaq: 0,
		schemaRecipe: 0,
		descriptionTokens: new Set(),
		bodyTokens: new Set(),
		prices: new Set(),
		breadcrumbs: new Set(),
		hiddenClasses: new Set(),
		hiddenIds: new Set(),
		host: parseHost(url),
	};

	walk(tree, (node) => {
		if (!isElement(node)) {
			return;
		}
		if (node.tagName === "meta") {
			handleMetaElement(node, signals);
			return;
		}
		if (node.tagName === "link" && !signals.host && stringProperty(node, "rel") === "canonical") {
			signals.host = parseHost(stringProperty(node, "href"));
			return;
		}
		if (node.tagName === "script") {
			handleScriptElement(node, signals);
			return false;
		}
		if (node.tagName === "style") {
			parseHiddenCss(textOf(node), signals.hiddenClasses, signals.hiddenIds);
			return false;
		}
	});

	return signals;
};

const CHROME_HREF =
	/(?:^|\/)(?:login|log-in|signin|sign-in|signup|sign-up|register|logout|cart|basket|checkout|account|my-account|wishlist|privacy|terms|tos|legal|cookie|cookies|contact|about-us|careers|help|support|faq|search|tag|tags|author|authors|user|users|profile|share|subscribe|newsletter)(?:[/?#]|$)|^(?:mailto:|tel:|javascript:)|(?:facebook\.com\/sharer|twitter\.com\/intent|x\.com\/intent|linkedin\.com\/share)/i;

const ICON_OR_AVATAR_IMG = /(?:avatar|profile[-_]?image|icon|emoji|favicon|logo|badge|pixel|spacer|clear\.gif)/i;

const framesOf = (frame: BlockFrame | undefined): BlockFrame[] => {
	const out: BlockFrame[] = [];
	for (let current = frame; current; current = current.parent) {
		out.push(current);
	}
	return out.reverse();
};

const lowestCommon = (a: BlockFrame[], b: BlockFrame[]): BlockFrame | undefined => {
	let common: BlockFrame | undefined;
	for (let index = 0; index < Math.min(a.length, b.length); index++) {
		if (a[index] !== b[index]) {
			break;
		}
		common = a[index];
	}
	return common;
};

const diceAndCover = (tokens: string[], ref: Set<string>): [number, number] => {
	if (ref.size === 0 || tokens.length === 0) {
		return [0, 0];
	}
	const set = new Set(tokens);
	let common = 0;
	for (const token of set) {
		if (ref.has(token)) {
			common += 1;
		}
	}
	return [(2 * common) / (set.size + ref.size), common / ref.size];
};

/** Normalizes a URL to its directory prefix (`host/seg1/` or `host/seg1/seg2/`) for sibling-link clustering. */
const urlDirPrefix = (href: string, pageHost: string): { prefix?: string; external: boolean } => {
	const trimmed = href.trim();
	if (!trimmed || trimmed.startsWith("#") || /^(?:mailto:|tel:|javascript:)/i.test(trimmed)) {
		return { external: false };
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed, pageHost ? `https://${pageHost}/` : "https://page.local/");
	} catch {
		return { external: false };
	}
	const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
	const external = pageHost !== "" && host !== "page.local" && host !== pageHost;
	const segs = parsed.pathname.split("/").filter(Boolean);
	if (segs.length < 2) {
		return { external };
	}
	// Group items sharing the parent directory (e.g. /products/<slug> -> host/products)
	const dir = segs
		.slice(0, Math.min(segs.length - 1, 2))
		.join("/")
		.toLowerCase();
	return { prefix: `${host}/${dir}`, external };
};

interface BlockMediaInfo {
	hrefs: string[];
	hasLargeImg: boolean;
	hasSmallImg: boolean;
}

const isSmallIconImg = (node: Element): boolean => {
	const w = numericProperty(node, "width") ?? numericProperty(node, "data-rwidth") ?? 0;
	const h = numericProperty(node, "height") ?? numericProperty(node, "data-rheight") ?? 0;
	if ((w > 0 && w <= 48) || (h > 0 && h <= 48)) {
		return true;
	}
	const src = stringProperty(node, "src") ?? "";
	return ICON_OR_AVATAR_IMG.test(`${classList(node).join(" ")} ${src}`);
};

const collectBlockMedia = (block: TextBlock): BlockMediaInfo => {
	const hrefs: string[] = [];
	const cardHref = block.link ? stringProperty(block.link, "href") : undefined;
	if (cardHref) {
		hrefs.push(cardHref);
	}
	let hasLargeImg = false;
	let hasSmallImg = false;

	const visit = (node: Hast): void => {
		if (!isElement(node)) {
			return;
		}
		if (node.tagName === "a") {
			const href = stringProperty(node, "href");
			if (href && hrefs.length < 16) {
				hrefs.push(href);
			}
		} else if (node.tagName === "img") {
			if (isSmallIconImg(node)) {
				hasSmallImg = true;
			} else {
				hasLargeImg = true;
			}
		}
		for (const child of node.children) {
			if (isElement(child) && child !== block.owner && child.tagName === "div") {
				continue;
			}
			visit(child as Hast);
		}
	};

	visit(block.owner);
	return { hrefs, hasLargeImg, hasSmallImg };
};

const isCssHiddenChain = (block: TextBlock, signals: PageSignals): number => {
	if (signals.hiddenClasses.size === 0 && signals.hiddenIds.size === 0) {
		return 0;
	}
	for (let frame: BlockFrame | undefined = block.frame; frame; frame = frame.parent) {
		const id = stringProperty(frame.element, "id");
		if (id && signals.hiddenIds.has(id)) {
			return 1;
		}
		for (const cls of classList(frame.element)) {
			if (signals.hiddenClasses.has(cls)) {
				return 1;
			}
		}
	}
	return 0;
};

interface PageFeatureLookups {
	descDice: Float32Array;
	descCover: Float32Array;
	bodyDice: Float32Array;
	descAnchorPath: BlockFrame[];
	media: BlockMediaInfo[];
	dirCounts: Map<string, number>;
	dirChars: Map<string, number>;
	blockPrefixes: Set<string>[];
	textCounts: Map<string, number>;
	normTexts: string[];
}

const buildPageLookups = (blocks: TextBlock[], signals: PageSignals): PageFeatureLookups => {
	const count = blocks.length;
	const descDice = new Float32Array(count);
	const descCover = new Float32Array(count);
	const bodyDice = new Float32Array(count);
	const media: BlockMediaInfo[] = new Array(count);
	const dirCounts = new Map<string, number>();
	const dirChars = new Map<string, number>();
	const blockPrefixes: Set<string>[] = new Array(count);
	const textCounts = new Map<string, number>();
	const normTexts: string[] = new Array(count);
	let descAnchor = -1;
	let bestDesc = 0;

	for (let i = 0; i < count; i++) {
		const block = blocks[i];
		const tokens = tokenize(block.text.slice(0, 500));
		const [dd, dc] = diceAndCover(tokens, signals.descriptionTokens);
		descDice[i] = dd;
		descCover[i] = dc;
		if (dd > bestDesc && block.linkChars < block.text.length * 0.6) {
			bestDesc = dd;
			descAnchor = i;
		}
		bodyDice[i] = diceAndCover(tokens, signals.bodyTokens)[0];

		const m = collectBlockMedia(block);
		media[i] = m;
		const prefixes = new Set<string>();
		for (const href of m.hrefs) {
			const { prefix } = urlDirPrefix(href, signals.host);
			if (prefix) {
				prefixes.add(prefix);
			}
		}
		blockPrefixes[i] = prefixes;
		for (const prefix of prefixes) {
			dirCounts.set(prefix, (dirCounts.get(prefix) ?? 0) + 1);
			dirChars.set(prefix, (dirChars.get(prefix) ?? 0) + block.text.length + 10);
		}

		const nt = normCompact(block.text);
		normTexts[i] = nt;
		if (nt.length >= 12) {
			textCounts.set(nt, (textCounts.get(nt) ?? 0) + 1);
		}
	}

	const descAnchorPath = bestDesc >= 0.25 && descAnchor >= 0 ? framesOf(blocks[descAnchor].frame) : [];
	return {
		descDice,
		descCover,
		bodyDice,
		descAnchorPath,
		media,
		dirCounts,
		dirChars,
		blockPrefixes,
		textCounts,
		normTexts,
	};
};

const hasPriceMatch = (text: string, prices: Set<string>): number => {
	if (prices.size === 0 || text.length > 160) {
		return 0;
	}
	for (const price of prices) {
		if (text.includes(price)) {
			return 1;
		}
	}
	return 0;
};

const writeHrefFeatures = (
	out: Float32Array,
	offset: number,
	block: TextBlock,
	hrefs: string[],
	prefixes: Set<string>,
	dirCounts: Map<string, number>,
	dirChars: Map<string, number>,
	host: string,
	denomChars: number,
): number => {
	const nHrefs = hrefs.length;
	let frag = 0;
	let chrome = 0;
	let ext = 0;
	const uniqueHrefs = new Set<string>();
	for (const href of hrefs) {
		const trimmed = href.trim();
		uniqueHrefs.add(trimmed);
		if (trimmed.startsWith("#")) {
			frag += 1;
		}
		if (CHROME_HREF.test(trimmed)) {
			chrome += 1;
		}
		if (urlDirPrefix(trimmed, host).external) {
			ext += 1;
		}
	}
	let maxDirCount = 0;
	let maxDirShare = 0;
	for (const prefix of prefixes) {
		const c = (dirCounts.get(prefix) ?? 1) - 1;
		if (c > maxDirCount) {
			maxDirCount = c;
		}
		const share = (dirChars.get(prefix) ?? 0) / denomChars;
		if (share > maxDirShare) {
			maxDirShare = share;
		}
	}
	let f = offset;
	out[f++] = nHrefs > 0 ? frag / nHrefs : 0;
	out[f++] = nHrefs > 0 ? chrome / nHrefs : 0;
	out[f++] = nHrefs > 0 ? ext / nHrefs : 0;
	out[f++] = Math.log1p(maxDirCount);
	out[f++] = Math.min(1, maxDirShare);
	out[f++] = block.link ? 1 : 0;
	out[f++] = nHrefs > 0 ? uniqueHrefs.size / nHrefs : 0;
	return f;
};

/**
 * Computes the 26 v4 extra features for every block, row-major in a Float32Array.
 */
export const v4BlockFeatures = (
	blocks: TextBlock[],
	signals: PageSignals,
	collector: MetricsCollector,
): Float32Array => {
	const count = blocks.length;
	const out = new Float32Array(count * V4_EXTRA_FEATURE_COUNT);
	if (count === 0) {
		return out;
	}

	const totalChars = Math.max(
		1,
		blocks.reduce((sum, block) => sum + block.text.length, 0),
	);
	const logBlocks = Math.log1p(count);
	const logChars = Math.log1p(totalChars);
	const denomChars = totalChars + count * 10;
	const lookups = buildPageLookups(blocks, signals);
	const seenTexts = new Set<string>();

	for (let i = 0; i < count; i++) {
		const block = blocks[i];
		let f = i * V4_EXTRA_FEATURE_COUNT;

		// Schema type flags (6)
		out[f++] = signals.schemaArticle;
		out[f++] = signals.schemaProduct;
		out[f++] = signals.schemaListing;
		out[f++] = signals.schemaForum;
		out[f++] = signals.schemaFaq;
		out[f++] = signals.schemaRecipe;

		// Description & body & price & breadcrumb anchors (6)
		out[f++] = lookups.descDice[i];
		out[f++] = lookups.descCover[i];
		if (lookups.descAnchorPath.length > 0) {
			const common = lowestCommon(framesOf(block.frame), lookups.descAnchorPath);
			out[f++] = common ? Math.min(1, collector.textLength(common.element) / totalChars) : 1;
		} else {
			out[f++] = -1;
		}
		out[f++] = lookups.bodyDice[i];
		out[f++] = hasPriceMatch(block.text, signals.prices);
		out[f++] = signals.breadcrumbs.size > 0 && signals.breadcrumbs.has(lookups.normTexts[i]) ? 1 : 0;

		// Link destination features (7)
		f = writeHrefFeatures(
			out,
			f,
			block,
			lookups.media[i].hrefs,
			lookups.blockPrefixes[i],
			lookups.dirCounts,
			lookups.dirChars,
			signals.host,
			denomChars,
		);

		// CSS hidden (1)
		out[f++] = isCssHiddenChain(block, signals);

		// Duplicate text (2)
		const nt = lookups.normTexts[i];
		const isTrackable = nt.length >= 12;
		const dupCount = isTrackable ? lookups.textCounts.get(nt) ?? 1 : 1;
		const isRepeat = isTrackable && seenTexts.has(nt) ? 1 : 0;
		if (isTrackable) {
			seenTexts.add(nt);
		}
		out[f++] = Math.log1p(dupCount - 1);
		out[f++] = isRepeat;

		// Image size cues (2)
		out[f++] = lookups.media[i].hasLargeImg ? 1 : 0;
		out[f++] = lookups.media[i].hasSmallImg && !lookups.media[i].hasLargeImg ? 1 : 0;

		// Page scale (2)
		out[f++] = logBlocks;
		out[f++] = logChars;
	}

	return out;
};

export interface DomTreeGroups {
	/** Direct block-level parent container ID per block (`0..C-1`, or `-1`). */
	par: Int32Array;
	/** Grandparent container ID per block (`0..C-1`, or `-1`). */
	gpar: Int32Array;
	/** Great-grandparent container ID per block (`0..C-1`, or `-1`). */
	ggpar: Int32Array;
	/** Repeated sibling-container group ID per block (≥3 same-shape sibling items under one parent), or `-1`. */
	sib: Int32Array;
}

const elementShape = (element: Element, cache: Map<Element, string>): string => {
	const cached = cache.get(element);
	if (cached !== undefined) {
		return cached;
	}
	const classes = classList(element)
		.map((c) => c.replace(/\d+/g, ""))
		.filter((c) => c.length > 0 && c.length <= 28)
		.sort()
		.slice(0, 4)
		.join(".");
	const shape = `${element.tagName}.${classes}`;
	cache.set(element, shape);
	return shape;
};

const assignAncestorGroupIds = (blocks: TextBlock[], level: number): Int32Array => {
	const count = blocks.length;
	const target = new Int32Array(count).fill(-1);
	const ids = new Map<Element, number>();
	const counts = new Map<number, number>();
	for (let i = 0; i < count; i++) {
		const el = ancestorAt(blocks[i], level);
		if (!el) {
			continue;
		}
		let id = ids.get(el);
		if (id === undefined) {
			id = ids.size;
			ids.set(el, id);
		}
		target[i] = id;
		counts.set(id, (counts.get(id) ?? 0) + 1);
	}
	for (let i = 0; i < count; i++) {
		if (target[i] >= 0 && (counts.get(target[i]) ?? 0) < 2) {
			target[i] = -1;
		}
	}
	return target;
};

const countChildShapes = (
	blocks: TextBlock[],
	shapeCache: Map<Element, string>,
): Map<Element, Map<string, Set<Element>>> => {
	const childShapeCounts = new Map<Element, Map<string, Set<Element>>>();
	for (const block of blocks) {
		for (let frame: BlockFrame | undefined = block.frame; frame?.parent; frame = frame?.parent) {
			const parentEl = frame.parent.element;
			let byShape = childShapeCounts.get(parentEl);
			if (!byShape) {
				byShape = new Map();
				childShapeCounts.set(parentEl, byShape);
			}
			const shape = elementShape(frame.element, shapeCache);
			let set = byShape.get(shape);
			if (!set) {
				set = new Set();
				byShape.set(shape, set);
			}
			set.add(frame.element);
		}
	}
	return childShapeCounts;
};

const assignRepeatedSiblingIds = (blocks: TextBlock[]): Int32Array => {
	const sib = new Int32Array(blocks.length).fill(-1);
	const shapeCache = new Map<Element, string>();
	const childShapeCounts = countChildShapes(blocks, shapeCache);
	const sibGroupIds = new Map<string, number>();
	const parentUid = new Map<Element, number>();

	for (const block of blocks) {
		for (let frame: BlockFrame | undefined = block.frame; frame?.parent; frame = frame?.parent) {
			const parentEl = frame.parent.element;
			const shape = elementShape(frame.element, shapeCache);
			if ((childShapeCounts.get(parentEl)?.get(shape)?.size ?? 0) < 3) {
				continue;
			}
			let pId = parentUid.get(parentEl);
			if (pId === undefined) {
				pId = parentUid.size;
				parentUid.set(parentEl, pId);
			}
			const key = `${pId}|${shape}`;
			let gId = sibGroupIds.get(key);
			if (gId === undefined) {
				gId = sibGroupIds.size;
				sibGroupIds.set(key, gId);
			}
			sib[block.index] = gId;
			break;
		}
	}

	return sib;
};

/**
 * Assigns per-page DOM container IDs (`par`, `gpar`, `ggpar`) and repeated sibling-group IDs
 * (`sib`) for hierarchical neural pooling.
 */
export const domTreeGroups = (blocks: TextBlock[], includeGgpar = true): DomTreeGroups => ({
	par: assignAncestorGroupIds(blocks, 1),
	gpar: assignAncestorGroupIds(blocks, 2),
	ggpar: includeGgpar ? assignAncestorGroupIds(blocks, 3) : new Int32Array(0),
	sib: assignRepeatedSiblingIds(blocks),
});
