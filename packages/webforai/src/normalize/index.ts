/**
 * HAST normalisation, applied after extraction and before the Markdown conversion.
 *
 * These passes repair markup patterns that `hast-util-to-mdast` cannot interpret on its own:
 * lazily-loaded images whose real URL lives in a data attribute, maths rendered twice for
 * accessibility, headings expressed only through ARIA, and inline semantics that Markdown has no
 * syntax for. Each one fixes an output defect observable on real pages.
 */

import type { Element, Nodes as Hast } from "hast";

import {
	classList,
	findElement,
	isElement,
	numericProperty,
	property,
	pruneInPlace,
	stringProperty,
	walk,
} from "../utils/hast-fast";

/** Attributes that hold the real image URL while `src` holds a placeholder. */
const LAZY_SRC_ATTRIBUTES = [
	"data-src",
	"data-original",
	"data-lazy-src",
	"data-original-src",
	"data-actualsrc",
	"data-hi-res-src",
	"data-echo",
];

/**
 * `src` values that are placeholders rather than real images.
 *
 * Every `data:` image qualifies, whatever its size. A large inline blob sitting beside a
 * `data-src` is still a placeholder — usually a blurred preview — and declining to replace it
 * loses the real image entirely, because a sourceless image is dropped further down the pipeline.
 */
const PLACEHOLDER_SRC = /^$|^data:image\/|^about:blank$|spacer\.gif$|blank\.(gif|png)$/i;

/**
 * Reads a `srcset`-shaped attribute.
 *
 * Two details make the plain property lookup fail: HAST stores the attribute under its DOM name
 * `srcSet`, and because it is a comma-separated list property the value arrives as an array.
 * Joining that array with spaces (the generic behaviour) destroys the entry boundaries, so the
 * commas have to be put back.
 */
const readSrcset = (element: Element, attribute: string): string | undefined => {
	// Goes through `property` rather than indexing directly: `data-srcset` is stored as
	// `dataSrcset`, so a raw lookup silently never matched.
	const raw = property(element, attribute);
	if (typeof raw === "string") {
		return raw;
	}
	if (Array.isArray(raw)) {
		return raw.join(", ");
	}
	return undefined;
};

/**
 * Picks the largest candidate from a `srcset`.
 *
 * Descriptors come in `w` (width) and `x` (density) forms; both are ordered, so the last entry
 * with the highest descriptor is the highest-resolution image.
 */
export const bestFromSrcset = (srcset: string): string | undefined => {
	let best: { url: string; weight: number } | undefined;

	for (const entry of srcset.split(",")) {
		const parts = entry.trim().split(/\s+/);
		const url = parts[0];
		if (!url) {
			continue;
		}

		const descriptor = parts[1];
		let weight = 1;
		if (descriptor?.endsWith("w")) {
			weight = Number.parseFloat(descriptor) || 1;
		} else if (descriptor?.endsWith("x")) {
			// Density descriptors are small numbers; scale them so they compare sensibly against
			// width descriptors when a srcset mixes the two.
			weight = (Number.parseFloat(descriptor) || 1) * 1000;
		}

		if (!best || weight > best.weight) {
			best = { url, weight };
		}
	}

	return best?.url;
};

/**
 * Gives every image a usable `src`.
 *
 * Lazy-loading is near-universal, and without this pass those images convert to `![alt]()` —
 * an empty link that is worse than no image at all.
 */
export const resolveImageSources = (tree: Hast): void => {
	walk(tree, (node) => {
		if (!isElement(node) || node.tagName !== "img") {
			return;
		}

		const current = stringProperty(node, "src");
		if (current && !PLACEHOLDER_SRC.test(current)) {
			return;
		}

		for (const attribute of LAZY_SRC_ATTRIBUTES) {
			const candidate = stringProperty(node, attribute);
			if (candidate && !PLACEHOLDER_SRC.test(candidate)) {
				node.properties.src = candidate;
				return;
			}
		}

		for (const attribute of ["srcSet", "srcset", "data-srcset"]) {
			const srcset = readSrcset(node, attribute);
			const best = srcset ? bestFromSrcset(srcset) : undefined;
			if (best) {
				node.properties.src = best;
				return;
			}
		}
	});
};

/** Alt text long enough to describe one picture, rather than name the product or person in several. */
const DESCRIPTIVE_ALT_LENGTH = 20;

/** Where a run of images ends even without text: the next cell of a table is another value. */
const IMAGE_RUN_BREAKS = new Set(["td", "th"]);

/**
 * Drops an image that repeats the one before it with no text in between: the same descriptive
 * alt text, or the same source shown exactly twice.
 *
 * Pages ship one picture several times — a light and a dark variant (react.dev), two crops for
 * two layouts (news front pages), a copy for no-script readers — and show one of them. Converted,
 * each is a line of its own saying the same thing. Only the first is kept. A short alt text does
 * not count, since a gallery names every shot after the product. The same source three times or
 * more is a pattern the page draws on purpose (rating stars), and a table cell starts over (a
 * check mark in each column), so those are left alone.
 */
export const dropRepeatedImages = (tree: Hast): void => {
	let previous: { src: string | undefined; alt: string } | undefined;
	let sameSource: Element[] = [];
	const repeats = new Set<Hast>();
	const endRun = (): void => {
		if (sameSource.length === 2) {
			repeats.add(sameSource[1]);
		}
		sameSource = [];
	};
	walk(tree, (node) => {
		if (node.type === "text") {
			if (node.value.trim() !== "") {
				endRun();
				previous = undefined;
			}
			return;
		}
		if (!isElement(node)) {
			return;
		}
		if (IMAGE_RUN_BREAKS.has(node.tagName)) {
			endRun();
			previous = undefined;
			return;
		}
		if (node.tagName !== "img") {
			return;
		}
		const src = stringProperty(node, "src");
		const alt = (stringProperty(node, "alt") ?? "").trim();
		if (previous && src !== previous.src && alt.length >= DESCRIPTIVE_ALT_LENGTH && alt === previous.alt) {
			repeats.add(node);
		} else if (previous && src !== undefined && src !== "" && src === previous.src) {
			sameSource.push(node);
		} else {
			endRun();
			previous = { src, alt };
			sameSource = [node];
		}
	});
	endRun();
	if (repeats.size > 0) {
		pruneInPlace(tree, (node) => !repeats.has(node));
	}
};

/** Inline style dimension matchers (`width: 16px`, `height: 16px`). */
const STYLE_WIDTH = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px\b/i;
const STYLE_HEIGHT = /(?:^|;)\s*height\s*:\s*(\d+(?:\.\d+)?)px\b/i;

/** Width hints embedded in CDN image URLs (`?w=32`, `&width=24`, `/w:16/`, `/w_24/`). */
const URL_WIDTH_HINT = /(?:[?&](?:w|width)=|\/(?:w|width)[_:=])(\d+)\b/i;

/** Tracking pixels and 1×1 beacons that carry no visual content. */
const TRACKING_PIXEL_URL =
	/scorecardresearch\.com\/p\b|pixel\.wp\.com|doubleclick\.net|facebook\.com\/tr\b|google-analytics\.com|googletagmanager\.com|(?:^|\/)(?:clear|spacer|blank|pixel|1x1|transparent)\.(?:gif|png)(?:[?#]|$)/i;

/** Class or URL patterns for small UI icons, avatars and theme chrome images. */
const ICON_OR_AVATAR =
	/(?:^|[-_/])(?:avatar|profile[-_]?image|hatena-id-icon|user[-_]?icon|emoji|favicon|icon)(?:[-_/.]|$)/i;

/** Math/formula images whose alt or class carries LaTeX — never dropped by size. */
const MATH_IMAGE_CLASS = /^(?:latex|tex|math|mwe-math)/i;

const SMALL_IMAGE_MAX_PX = 32;
const AVATAR_IMAGE_MAX_PX = 48;
const EMOJI_IMAGE = /(?:^|\b)(?:emoji|wp-smiley|twemoji)(?:\b|$)/i;

const parsePx = (value: string | undefined): number | undefined => {
	if (!value) {
		return undefined;
	}
	const trimmed = value.trim();
	// Only bare numbers or explicit `px` values are pixel dimensions; `%`, `em`, `rem`, `vw` are not.
	const match = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(trimmed);
	if (!match) {
		return undefined;
	}
	const parsed = Number.parseFloat(match[1]);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const parseAttrPx = (node: Element, name: string): number | undefined => {
	const raw = node.properties?.[name];
	if (typeof raw === "number") {
		return Number.isFinite(raw) && raw > 0 ? raw : undefined;
	}
	if (typeof raw === "string") {
		return parsePx(raw);
	}
	return undefined;
};

const imageDimensions = (node: Element): { width?: number; height?: number } => {
	const style = stringProperty(node, "style") ?? "";
	const widths = [
		parseAttrPx(node, "width"),
		parsePx(style.match(STYLE_WIDTH)?.[1]),
		parseAttrPx(node, "data-rwidth"),
		parseAttrPx(node, "dataRwidth"),
	].filter((value): value is number => value !== undefined && value > 0);
	const heights = [
		parseAttrPx(node, "height"),
		parsePx(style.match(STYLE_HEIGHT)?.[1]),
		parseAttrPx(node, "data-rheight"),
		parseAttrPx(node, "dataRheight"),
	].filter((value): value is number => value !== undefined && value > 0);

	if (widths.length === 0 && heights.length === 0) {
		const src = stringProperty(node, "src") ?? "";
		const hint = parsePx(src.match(URL_WIDTH_HINT)?.[1]);
		if (hint !== undefined) {
			widths.push(hint);
		}
	}

	return {
		width: widths.length > 0 ? Math.min(...widths) : undefined,
		height: heights.length > 0 ? Math.min(...heights) : undefined,
	};
};

const isEmojiImage = (node: Element): boolean => {
	const src = stringProperty(node, "src") ?? "";
	return EMOJI_IMAGE.test(`${classList(node).join(" ")} ${src}`);
};

const isMathImage = (node: Element): boolean => {
	if (stringProperty(node, "data-latex") || stringProperty(node, "data-math")) {
		return true;
	}
	return classList(node).some((name) => MATH_IMAGE_CLASS.test(name));
};

/**
 * Drops tracking pixels, tiny decorative icons and inline author avatars.
 *
 * Pages embed 1×1 beacons (e.g. Comscore inside `<noscript>`), 16×16 author avatars next to
 * usernames (Hatena), and tiny command icons inside headings. Converted to Markdown, each one
 * adds a noisy `![](https://…)` link with no information. Math images, table status icons, and
 * 3+ repeated star-rating runs are spared.
 */
const withinPx = (width: number | undefined, height: number | undefined, limit: number): boolean =>
	(width !== undefined && width <= limit) || (height !== undefined && height <= limit);

const isDecorativeImage = (
	child: Element,
	inHeading: boolean,
	inTableCell: boolean,
	srcCounts: Map<string, number>,
): boolean => {
	if (isMathImage(child)) {
		return false;
	}
	const src = stringProperty(child, "src") ?? "";
	const alt = (stringProperty(child, "alt") ?? "").trim();
	const { width, height } = imageDimensions(child);

	if (TRACKING_PIXEL_URL.test(src) || withinPx(width, height, 2)) {
		return true;
	}
	if (inTableCell || (!inHeading && src && (srcCounts.get(src) ?? 0) >= 3 && !ICON_OR_AVATAR.test(src))) {
		return false;
	}

	const isSmall = withinPx(width, height, SMALL_IMAGE_MAX_PX);
	const isAvatarSized = withinPx(width, height, AVATAR_IMAGE_MAX_PX);
	const looksIconOrAvatar = ICON_OR_AVATAR.test(`${classList(child).join(" ")} ${src}`);

	return (
		(isSmall && (alt === "" || inHeading || looksIconOrAvatar)) ||
		(isAvatarSized && looksIconOrAvatar && alt === "") ||
		(inHeading && alt === "" && /\.(?:gif|png|svg)(?:[?#]|$)/i.test(src))
	);
};

export const dropDecorativeImages = (tree: Hast): void => {
	const srcCounts = new Map<string, number>();
	walk(tree, (node) => {
		if (isElement(node) && node.tagName === "img") {
			const src = stringProperty(node, "src");
			if (src) {
				srcCounts.set(src, (srcCounts.get(src) ?? 0) + 1);
			}
		}
	});

	const doomed = new Set<Element>();
	const handleImg = (children: Hast[], index: number, child: Element, heading: boolean, cell: boolean): void => {
		const alt = (stringProperty(child, "alt") ?? "").trim();
		if (alt && isEmojiImage(child)) {
			children[index] = { type: "text", value: alt };
		} else if (isDecorativeImage(child, heading, cell, srcCounts)) {
			doomed.add(child);
		}
	};
	const visit = (node: Hast, inHeading: boolean, inTableCell: boolean): void => {
		if (!("children" in node)) {
			return;
		}
		const children = node.children as Hast[];
		for (let i = 0; i < children.length; i++) {
			const child = children[i];
			if (!isElement(child)) {
				continue;
			}
			const heading = inHeading || /^h[1-6]$/.test(child.tagName);
			const cell = inTableCell || child.tagName === "td" || child.tagName === "th";
			if (child.tagName === "img") {
				handleImg(children, i, child, heading, cell);
			} else {
				visit(child, heading, cell);
			}
		}
	};

	visit(tree, false, false);
	if (doomed.size > 0) {
		pruneInPlace(tree, (node) => !(isElement(node) && doomed.has(node)));
	}
};

/** KaTeX renders the formula twice; the styled HTML copy is the redundant one. */
const katexDuplicates = (node: Element): Element[] => {
	const classes = classList(node);
	if (!(classes.includes("katex") || classes.includes("katex-display"))) {
		return [];
	}

	const hasMathml = node.children.some(
		(child) => isElement(child) && classList(child).includes("katex-mathml") && hasMathSource(child),
	);
	if (!hasMathml) {
		return [];
	}

	return node.children.filter((child): child is Element => isElement(child) && classList(child).includes("katex-html"));
};

/**
 * MediaWiki renders each formula as MathML plus a fallback PNG whose `alt` holds the LaTeX.
 *
 * Converting both yields the expression twice — once as `$...$` and once as an image whose alt
 * text is the same formula. The MathML is kept because it becomes real LaTeX.
 */
const mediawikiDuplicates = (node: Element): Element[] => {
	if (!classList(node).includes("mwe-math-element") || !hasMathSource(node)) {
		return [];
	}
	return node.children.filter(
		(child): child is Element =>
			isElement(child) && classList(child).some((name) => name.startsWith("mwe-math-fallback-image")),
	);
};

/** MathJax v3 keeps the source MathML in an assistive node beside the rendered glyphs. */
const mathjaxDuplicates = (node: Element): Element[] => {
	if (node.tagName !== "mjx-container") {
		return [];
	}
	const hasMathml = node.children.some(
		(child) => isElement(child) && child.tagName === "mjx-assistive-mml" && hasMathSource(child),
	);
	if (!hasMathml) {
		return [];
	}
	return node.children.filter((child): child is Element => isElement(child) && child.tagName !== "mjx-assistive-mml");
};

/** A wrapper alone is not an alternative formula; some renderers omit assistive MathML. */
const hasMathSource = (node: Element): boolean =>
	Boolean(findElement(node, (element) => element.tagName === "math" && element.children.length > 0));

/**
 * Removes the duplicated half of a rendered maths expression.
 *
 * KaTeX and MathJax emit the formula twice — once as MathML for screen readers and once as
 * styled HTML for sighted users — so converting both yields the expression twice in a row
 * (`$E$E`). The MathML copy is kept because it converts losslessly to LaTeX.
 */
export const dedupeRenderedMath = (tree: Hast): void => {
	const doomed = new Set<Element>();

	walk(tree, (node) => {
		if (!isElement(node)) {
			return;
		}
		for (const duplicate of [...katexDuplicates(node), ...mathjaxDuplicates(node), ...mediawikiDuplicates(node)]) {
			doomed.add(duplicate);
		}
	});

	if (doomed.size > 0) {
		pruneInPlace(tree, (node) => !(isElement(node) && doomed.has(node)));
	}
};

/**
 * Turns ARIA headings into real heading elements.
 *
 * Component libraries frequently render headings as `<div role="heading" aria-level="2">`, which
 * carries the same meaning as `<h2>` but converts to an anonymous paragraph.
 */
export const promoteAriaHeadings = (tree: Hast): void => {
	walk(tree, (node) => {
		if (!isElement(node) || stringProperty(node, "role") !== "heading") {
			return;
		}
		if (/^h[1-6]$/.test(node.tagName)) {
			return;
		}

		const level = numericProperty(node, "aria-level") ?? 2;
		const clamped = Math.min(6, Math.max(1, Math.round(level)));
		node.tagName = `h${clamped}`;
	});
};

/**
 * Classes of icon fonts that draw a glyph from a ligature: the element's text is the icon's name
 * (`<i class="material-icons">query_builder</i>`), which would otherwise appear in the output.
 */
const LIGATURE_ICON = /^(?:material-icons(?:-[a-z]+)?|material-symbols-[a-z]+)$/;

/** An icon name as written for a ligature font: `query_builder`, `arrow_forward`, `home`. */
const ICON_NAME = /^\s*[a-z][a-z0-9_]*\s*$/;

/**
 * Removes ligature icon-font glyphs, whose text is an icon name rather than content. Only
 * leaf elements holding just such a name qualify: sites also put the icon class on containers
 * (a `<label class="material-icons">` around a heading) to draw an icon with CSS.
 */
export const removeIconFonts = (tree: Hast): void => {
	const isIcon = (node: Hast) =>
		isElement(node) &&
		classList(node).some((name) => LIGATURE_ICON.test(name)) &&
		node.children.every((child) => child.type === "text") &&
		ICON_NAME.test(node.children.map((child) => (child.type === "text" ? child.value : "")).join(""));
	if (findElement(tree, isIcon)) {
		pruneInPlace(tree, (node) => !isIcon(node));
	}
};

const textOfNode = (node: Hast): string =>
	node.type === "text" ? node.value : "children" in node ? node.children.map(textOfNode).join("") : "";

/** What a permalink shows beside the title: a pilcrow, hash, section or link sign — or nothing, for an icon. */
const PERMALINK_GLYPH = /^(?:¶|#|§|🔗|⚓|\uFE0E|\uFE0F|\u200B)*$/u;

/**
 * Unwraps a heading's permalink: `<h2 id="x"><a href="#x">Title</a></h2>` (MDN, docsify's
 * `#/page?id=x`) is an affordance for copying the section's URL, not a link to follow, and
 * converts to `## [Title](#x)`. Only an in-page (`#…`) link that covers the heading's entire
 * text qualifies: a heading that links to another page, or one with a link inside a longer
 * title, keeps its link. An in-page link beside the title that shows only a sign or an icon
 * (Sphinx's `¶`, GitHub's chain icon) is the same affordance and is removed.
 */
export const unwrapHeadingAnchors = (tree: Hast): void => {
	walk(tree, (node) => {
		if (!(isElement(node) && /^h[1-6]$/.test(node.tagName))) {
			return;
		}
		const isSignAnchor = (child: Hast): boolean =>
			isElement(child) &&
			child.tagName === "a" &&
			Boolean(stringProperty(child, "href")?.startsWith("#")) &&
			PERMALINK_GLYPH.test(textOfNode(child).trim());
		if (node.children.some(isSignAnchor)) {
			node.children = node.children.filter((child) => !isSignAnchor(child));
		}
		const title = textOfNode(node).trim();
		if (title === "") {
			return;
		}
		const anchorAt = node.children.findIndex(
			(child) =>
				isElement(child) &&
				child.tagName === "a" &&
				stringProperty(child, "href")?.startsWith("#") &&
				textOfNode(child).trim() === title,
		);
		const anchor = node.children[anchorAt];
		if (isElement(anchor)) {
			node.children.splice(anchorAt, 1, ...anchor.children);
		}
	});
};

/** Language names that documentation sites print as a code block's label. */
const LABEL_LANGUAGES = new Set([
	"js",
	"javascript",
	"ts",
	"typescript",
	"jsx",
	"tsx",
	"html",
	"css",
	"scss",
	"json",
	"bash",
	"sh",
	"shell",
	"console",
	"python",
	"py",
	"sql",
	"xml",
	"yaml",
	"toml",
	"http",
	"rust",
	"go",
	"java",
	"kotlin",
	"swift",
	"c",
	"cpp",
	"md",
	"markdown",
	"diff",
]);

/** Sphinx names a block's language on a wrapper: `<div class="highlight-python notranslate">`. */
const WRAPPER_LANGUAGE = /^highlight-([A-Za-z][\w+#.-]*)$/;

/** `highlight-default` is the project's default lexer; these name no language. */
const NOT_A_LANGUAGE = new Set(["default", "text", "none"]);

const hasClass = (node: Hast, name: string): boolean => isElement(node) && classList(node).includes(name);

/**
 * Copies the language a wrapper declares onto the code block inside it.
 *
 * Sphinx (Python, Flask, Django and most Read the Docs sites) writes
 * `<div class="highlight-python notranslate"><div class="highlight"><pre>…`: the `pre` and its
 * tokens carry no language, so the fence came out bare. The name is set as `data-language`, which
 * the code handler reads after a `language-*` class of the block's own. Only that shape counts —
 * a wrapper that is not itself `.highlight` and holds a `div.highlight` — because other sites use
 * `highlight-*` classes for other things (GitHub's `highlight highlight-text-html-basic`).
 */
/** Wrapper containers that may declare a code block's language via `data-lang` / `data-language`. */
const CODE_WRAPPER_TAGS = new Set(["div", "figure", "section"]);

/** Valid fence language token copied from a wrapper attribute. */
const WRAPPER_ATTR_LANGUAGE = /^[A-Za-z][\w+#.-]{0,31}$/;

/** Natural-language locale tags commonly placed on page wrappers (`<div data-lang="en">`), never code languages. */
const LOCALE_LANGUAGE_CODES = new Set([
	"en",
	"ja",
	"zh",
	"ko",
	"fr",
	"de",
	"es",
	"pt",
	"it",
	"ru",
	"ar",
	"nl",
	"sv",
	"vi",
	"th",
	"id",
	"tr",
	"uk",
	"he",
	"hi",
	"fa",
]);
const BCP47_LOCALE_RE = /^[a-z]{2,3}-[a-z]{2,4}$/i;

const isLocaleCode = (value: string): boolean => {
	const lower = value.toLowerCase();
	return LOCALE_LANGUAGE_CODES.has(lower) || BCP47_LOCALE_RE.test(lower);
};

/** Finds a `<pre>` nested at most `maxDepth` element levels below `root` (true code wrappers only). */
const findShallowPre = (root: Element, maxDepth: number): Element | undefined => {
	if (maxDepth <= 0) {
		return undefined;
	}
	for (const child of root.children) {
		if (!isElement(child)) {
			continue;
		}
		if (child.tagName === "pre") {
			return child;
		}
		const nested = findShallowPre(child, maxDepth - 1);
		if (nested) {
			return nested;
		}
	}
	return undefined;
};

export const readWrapperLanguages = (tree: Hast): void => {
	walk(tree, (node) => {
		if (!(isElement(node) && CODE_WRAPPER_TAGS.has(node.tagName))) {
			return;
		}
		const attrLang = (stringProperty(node, "data-lang") ?? stringProperty(node, "data-language"))?.trim();
		if (
			attrLang &&
			WRAPPER_ATTR_LANGUAGE.test(attrLang) &&
			!NOT_A_LANGUAGE.has(attrLang.toLowerCase()) &&
			!isLocaleCode(attrLang)
		) {
			const pre = findShallowPre(node, 2);
			if (pre && pre.properties.dataLanguage === undefined) {
				pre.properties.dataLanguage = attrLang;
			}
			// Never halt subtree traversal: inner wrappers may carry their own language attributes or classes.
		}
		if (node.tagName !== "div") {
			return;
		}
		const classes = classList(node);
		const language = classes
			.map((name) => name.match(WRAPPER_LANGUAGE)?.[1])
			.find((name) => name !== undefined && !NOT_A_LANGUAGE.has(name));
		const inner = node.children.find(
			(child) => isElement(child) && child.tagName === "div" && hasClass(child, "highlight"),
		);
		if (!(language && inner && !classes.includes("highlight"))) {
			return;
		}
		const pre = findElement(inner, (element) => element.tagName === "pre");
		if (pre && pre.properties.dataLanguage === undefined) {
			pre.properties.dataLanguage = language;
		}
		return false;
	});
};

/** Labels that name no language: the label goes, the fence stays without an info string. */
const LABEL_NO_LANGUAGE = new Set(["plain", "plaintext", "text"]);

/**
 * Folds a code block's language label into the block. Documentation sites print the language
 * in a header beside the `<pre>` (MDN's `.code-example > .example-header > .language-name`);
 * converted, it is a stray `js` paragraph above the fence. Only an element whose children are
 * exactly the label and the `<pre>` qualifies, the label must be a known language name, and a
 * heading is never treated as a label. The label becomes the `<pre>`'s `data-language` unless it
 * already declares one; class-declared languages still take precedence in the code handler.
 */
export const foldCodeLabels = (tree: Hast): void => {
	walk(tree, (node) => {
		if (!isElement(node) || node.tagName === "pre") {
			return;
		}
		const elements = node.children.filter(isElement);
		if (elements.length !== 2 || node.children.some((child) => child.type === "text" && child.value.trim() !== "")) {
			return;
		}
		const [label, pre] = elements;
		if (
			pre.tagName !== "pre" ||
			/^(h[1-6]|pre)$/.test(label.tagName) ||
			findElement(label, (el) => el.tagName === "pre")
		) {
			return;
		}
		const name = textOfNode(label).trim().toLowerCase();
		if (!(LABEL_LANGUAGES.has(name) || LABEL_NO_LANGUAGE.has(name))) {
			return;
		}
		if (LABEL_LANGUAGES.has(name) && pre.properties.dataLanguage === undefined) {
			pre.properties.dataLanguage = name;
		}
		node.children = node.children.filter((child) => child !== label);
	});
};

/** Inline elements that pages lay out side by side with CSS (margins, flex) instead of spaces. */
const SPACED_INLINE = new Set(["span", "time", "label"]);

/**
 * Script of a boundary character. A space goes in only where the script changes (a date running
 * into a CJK label, katakana into kanji): spans that split one word or one run of a script are
 * styling, and punctuation never takes a space before or after.
 *
 * In Chinese and Japanese the same boundaries also occur inside words (`9,300円`, `1件の`), where
 * the space is wrong; script alone cannot tell them apart. They are spaced anyway: on real pages
 * separate fields run together far more often than a span splits a word, and leaving CJK (or
 * digit–CJK) boundaries alone made more output worse than better.
 */
const SCRIPTS: [string, RegExp][] = [
	["latin", /\p{Script=Latin}/u],
	["digit", /\d/],
	...["Han", "Hiragana", "Katakana", "Hangul", "Cyrillic", "Greek", "Arabic", "Thai"].map((name): [string, RegExp] => [
		name,
		new RegExp(`\\p{Script=${name}}`, "u"),
	]),
];

const scriptOf = (char: string): string | undefined => SCRIPTS.find(([, pattern]) => pattern.test(char))?.[0];

const needsSpace = (left: string, right: string): boolean => {
	const a = scriptOf(left.slice(-1));
	const b = scriptOf(right.charAt(0));
	return a !== undefined && b !== undefined && a !== b;
};
const NO_SPACING = new Set(["pre", "code", "kbd", "samp", "ruby", "math", "svg"]);

/**
 * Puts a space between adjacent inline elements that the page separates only visually:
 * `<span>时间：2026-04-10</span><span>点击次数：262</span>` would otherwise read as one run. Only
 * where the script changes across the boundary (see {@link scriptOf}).
 */
export const separateAdjacentInlines = (tree: Hast): void => {
	const visit = (node: Hast): void => {
		if (!("children" in node) || (isElement(node) && NO_SPACING.has(node.tagName))) {
			return;
		}
		const children = node.children as Hast[];
		for (let index = children.length - 1; index > 0; index--) {
			const left = children[index - 1];
			const right = children[index];
			if (
				isElement(left) &&
				isElement(right) &&
				SPACED_INLINE.has(left.tagName) &&
				SPACED_INLINE.has(right.tagName) &&
				needsSpace(textOfNode(left), textOfNode(right))
			) {
				children.splice(index, 0, { type: "text", value: " " } as Hast);
			}
		}
		for (const child of children) {
			visit(child);
		}
	};
	visit(tree);
};

/** The class a documentation theme gives the title line of a note, tip or warning box. */
const ADMONITION_TITLE =
	/admonition-?title|admonitionheading|alert-heading|markdown-alert-title|custom-block-title|aside__title|callout-title/i;

const ADMONITION_CONTAINERS = new Set(["div", "aside", "section"]);

/**
 * Turns a note, tip or warning box into a block quote that opens with its title in bold.
 *
 * Sphinx and MkDocs (`.admonition-title`), Docusaurus, Docsy (`.alert-heading`), GitHub
 * (`.markdown-alert-title`), VitePress and Starlight all mark the box's title line with a class
 * and draw the box with CSS. Converted as plain elements the title became a paragraph or a
 * heading of its own ("#### Note:") and the box's text ran on as body text. A box is recognised
 * by its title's class only, so banners and alerts without one are left alone.
 */
export const quoteAdmonitions = (tree: Hast): void => {
	walk(tree, (node) => {
		if (!(isElement(node) && ADMONITION_CONTAINERS.has(node.tagName))) {
			return;
		}
		const titleAt = node.children.findIndex(
			(child) => isElement(child) && classList(child).some((name) => ADMONITION_TITLE.test(name)),
		);
		if (titleAt < 0) {
			return;
		}
		const text = textOfNode(node.children[titleAt]).trim();
		const title: Element[] = text
			? [
					{
						type: "element",
						tagName: "p",
						properties: {},
						children: [
							{ type: "element", tagName: "strong", properties: {}, children: [{ type: "text", value: text }] },
						],
					},
				]
			: [];
		node.tagName = "blockquote";
		node.children.splice(titleAt, 1, ...title);
	});
};

export interface NormalizeOptions {
	/** Resolve lazily-loaded image URLs and drop an image that repeats the one before it. Default `true`. */
	images?: boolean;
	/** Drop the duplicated half of KaTeX/MathJax output. Default `true`. */
	math?: boolean;
	/** Promote `role="heading"` elements to real headings. Default `true`. */
	ariaHeadings?: boolean;
	/** Remove ligature icon-font glyphs (Material Icons/Symbols). Default `true`. */
	iconFonts?: boolean;
	/** Unwrap in-page permalink anchors that cover a heading's whole text. Default `true`. */
	headingAnchors?: boolean;
	/** Fold a language label printed beside a code block, or named on its wrapper, into the block. Default `true`. */
	codeLabels?: boolean;
	/** Separate adjacent inline elements laid out side by side. Default `true`. */
	inlineSpacing?: boolean;
	/** Convert note, tip and warning boxes to block quotes with a bold title. Default `true`. */
	admonitions?: boolean;
}

/**
 * Applies every normalisation pass, in place.
 *
 * @param tree - The HAST tree to normalise. Mutated directly.
 * @param options - {@link NormalizeOptions}
 */
export const normalizeHast = (tree: Hast, options: NormalizeOptions = {}): Hast => {
	const {
		images = true,
		math = true,
		ariaHeadings = true,
		iconFonts = true,
		headingAnchors = true,
		codeLabels = true,
		inlineSpacing = true,
		admonitions = true,
	} = options;

	if (images) {
		resolveImageSources(tree);
		dropDecorativeImages(tree);
		dropRepeatedImages(tree);
	}
	if (math) {
		dedupeRenderedMath(tree);
	}
	if (ariaHeadings) {
		promoteAriaHeadings(tree);
	}
	if (iconFonts) {
		removeIconFonts(tree);
	}
	if (headingAnchors) {
		unwrapHeadingAnchors(tree);
	}
	if (codeLabels) {
		foldCodeLabels(tree);
		readWrapperLanguages(tree);
	}
	if (admonitions) {
		quoteAdmonitions(tree);
	}
	if (inlineSpacing) {
		separateAdjacentInlines(tree);
	}

	return tree;
};
