import type { Nodes as Hast } from "hast";
import { parseHtml } from "./utils/parse-html";

import type { ExtractorSelectors } from "./extractors/run-extractors";
import type { ExtractionReport } from "./extractors/types";
import { type HtmlToMdastOptions, htmlToMdastWithDefault } from "./html-to-mdast-core";
import { type MdastToMarkdownOptions, mdastToMarkdown } from "./mdast-to-markdown";
import { type PageMetadata, extractMetadata, toFrontmatter } from "./metadata";
import { getLangFromStr } from "./utils/hast-utils";

export interface HtmlToMarkdownOptions extends HtmlToMdastOptions {
	/**
	 * The URL relative links and image sources are resolved against. Defaults to `url`, the
	 * page's own address; pass an empty string to keep them as the page wrote them.
	 */
	baseUrl?: string;
	/**
	 * Prepend a YAML front-matter block describing the page.
	 *
	 * Metadata is read from JSON-LD, Open Graph and ordinary meta tags. Nothing is emitted when
	 * the page publishes none, so the option is safe to leave on for mixed inputs.
	 */
	frontmatter?: boolean;
	/**
	 * Prepend the page title as a top-level heading when the extracted content lacks it.
	 *
	 * Defaults to `true`. Article containers often exclude the `<h1>`, leaving the conversion to
	 * open mid-article with no indication of what the page is. Set to `false` to keep only what
	 * the extractor found.
	 */
	title?: boolean;
	/** Formatting options passed to [mdast-util-to-markdown](https://github.com/syntax-tree/mdast-util-to-markdown). */
	formatting?: Omit<MdastToMarkdownOptions, "baseUrl">;
}

export interface HtmlToMarkdownResult {
	markdown: string;
	metadata: PageMetadata;
	/**
	 * What the extractor reported: which one ran (`kiwame`, `takumi`, `adapter`) and, for the
	 * learned extractor, `confidence` — the expected token F1 of the content against the page's
	 * main content, 0–1. Low values flag pages worth a second look. Absent with custom
	 * extractors that report nothing.
	 */
	extraction?: ExtractionReport;
}

export const htmlToMarkdownWithMetadataUsing = (
	htmlOrHast: string | Hast,
	defaultExtractors: ExtractorSelectors,
	options?: HtmlToMarkdownOptions,
): HtmlToMarkdownResult => {
	const { baseUrl, frontmatter, title, formatting: toMarkdownOptions, ...toMdastOptions } = options || {};

	const hast = typeof htmlOrHast === "string" ? parseHtml(htmlOrHast, { fragment: true }) : htmlOrHast;
	const isOwned = typeof htmlOrHast === "string";

	const declaredLang = typeof htmlOrHast === "string" ? getLangFromStr(htmlOrHast) : undefined;
	const metadata = extractMetadata(hast);
	if (declaredLang && !metadata.lang) {
		metadata.lang = declaredLang;
	}

	let extraction: ExtractionReport | undefined;
	const mdast = htmlToMdastWithDefault(hast, defaultExtractors, {
		...toMdastOptions,
		onExtraction: (report) => {
			extraction = report;
			toMdastOptions.onExtraction?.(report);
		},
		owned: isOwned,
		lang: toMdastOptions.lang ?? metadata.lang,
		url: toMdastOptions.url ?? metadata.canonicalUrl,
	});

	const body = mdastToMarkdown(mdast, { baseUrl: baseUrl ?? toMdastOptions.url, ...toMarkdownOptions });
	const pageUrl = toMdastOptions.url ?? metadata.canonicalUrl;
	const titled = title === false ? body : withTitle(body, headingTitle(metadata.title, metadata.siteName, pageUrl));
	const markdown = frontmatter ? `${toFrontmatter(metadata)}${titled}` : titled;

	return extraction ? { markdown, metadata, extraction } : { markdown, metadata };
};

const TITLE_SEPARATOR = /\s+[-|–—·•:]\s+|\s*[｜|]\s*/;
const SITE_SECTION = /^(docs|documentation|blog|news|wiki|developers?|devblog|help|support|reference)$/;
const compact = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

const siteNames = (siteName: string | undefined, url: string | undefined): string[] => {
	const names = siteName ? siteName.split(TITLE_SEPARATOR).map(compact) : [];
	try {
		const labels = url ? new URL(url).hostname.split(".") : [];
		const meaningful = labels.slice(0, -1).filter((label) => label !== "www");
		names.push(...meaningful.map(compact), compact(meaningful.join("")), compact(labels.join("").replace(/^www/, "")));
	} catch {
		// An unparsable URL contributes nothing.
	}
	return names.filter((name) => name.length >= 3);
};

export const headingTitle = (title: string | undefined, siteName?: string, url?: string): string | undefined => {
	if (!title) {
		return title;
	}
	const segments = title.split(TITLE_SEPARATOR);
	if (segments.length < 2) {
		return title;
	}
	const names = siteNames(siteName, url);
	if (names.length === 0) {
		return title;
	}

	const isSite = (segment: string): boolean => {
		const value = compact(segment);
		return (
			value.length > 0 &&
			names.some((name) => value === name || (value.startsWith(name) && SITE_SECTION.test(value.slice(name.length))))
		);
	};

	const last = segments[segments.length - 1];
	if (isSite(last)) {
		return stripSegment(title, last, "end");
	}
	if (siteName && compact(segments[0]) === compact(siteName)) {
		return stripSegment(title, segments[0], "start");
	}
	return title;
};

const stripSegment = (title: string, segment: string, edge: "start" | "end"): string => {
	const rest = edge === "end" ? title.slice(0, title.lastIndexOf(segment)) : title.slice(segment.length);
	const trimmed = rest.replace(edge === "end" ? /[\s\-|–—·•:｜]+$/ : /^[\s\-|–—·•:｜]+/, "");
	return trimmed.length > 0 ? trimmed : title;
};

const TITLE_LOOKAHEAD = 400;

const withTitle = (body: string, title: string | undefined): string => {
	if (!title) {
		return body;
	}

	const opening = body.slice(0, TITLE_LOOKAHEAD);

	if (/^#\s+\S/m.test(opening)) {
		return body;
	}

	const leadingH2 = body.match(/^##\s+(.+)(?:\n|$)/);
	if (leadingH2) {
		const headingText = normalizeForCompare(leadingH2[1].replace(/[*_`]/g, ""));
		const wanted = normalizeForCompare(title);
		if (headingText === wanted || (wanted.length >= 12 && headingText.includes(wanted))) {
			return `# ${leadingH2[1].replace(/^\*\*(.+)\*\*$/, "$1")}${body.slice(
				leadingH2[0].length - (leadingH2[0].endsWith("\n") ? 1 : 0),
			)}`;
		}
	}

	if (mentionsTitle(opening, title)) {
		return body;
	}

	return `# ${title}\n\n${body}`;
};

const MIN_EMBEDDED_TITLE_LENGTH = 24;

const mentionsTitle = (opening: string, title: string): boolean => {
	const wanted = normalizeForCompare(title);
	if (wanted.length >= MIN_EMBEDDED_TITLE_LENGTH) {
		return normalizeForCompare(opening).includes(wanted);
	}
	return opening.split("\n").some((line) => normalizeForCompare(line.replace(/[#*_`>]/g, "")) === wanted);
};

const normalizeForCompare = (value: string): string => value.replace(/\s+/g, " ").trim().toLowerCase();
