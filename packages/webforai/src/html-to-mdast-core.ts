import type { Nodes as Hast } from "hast";
import { toMdast } from "hast-util-to-mdast";
import type { Nodes as Mdast } from "mdast";
import { parseHtml } from "./utils/parse-html";
import { resolveStreamedContent } from "./utils/react-streaming";
import { rescueStructuredEmbeds } from "./utils/structured-embeds";

import { extractMdast } from "./extract-mdast";
import { type ExtractorSelectors, runExtractorPipeline } from "./extractors/run-extractors";
import type { ExtractionReport } from "./extractors/types";
import { customAHandler } from "./mdast-handlers/custom-a-handler";
import { customCodeHandler } from "./mdast-handlers/custom-code-handler";
import { customDivHandler } from "./mdast-handlers/custom-div-handler";
import { customImgHandler } from "./mdast-handlers/custom-img-handler";
import { customTableHandler } from "./mdast-handlers/custom-table-handler";
import { definitionListHandler } from "./mdast-handlers/definition-list-handler";
import { mathHandler } from "./mdast-handlers/math-handler";
import { supSubHandler } from "./mdast-handlers/sup-sub-handler";
import { type NormalizeOptions, normalizeHast } from "./normalize";
import { cloneHast } from "./utils/hast-fast";
import { getLangFromHast, getLangFromStr, getUrlFromHast } from "./utils/hast-utils";

export type HtmlToMdastOptions = {
	/**
	 * An array of extractors to extract specific elements from the HTML.
	 * You can define your own functions in addition to the Extractor provided as a preset.
	 */
	extractors?: ExtractorSelectors;
	/** Whether to convert links to plain text. */
	linkAsText?: boolean;
	/** Whether to convert tables to plain text. */
	tableAsText?: boolean;
	/** Whether to hide images. */
	hideImage?: boolean;
	/** The language of the HTML. */
	lang?: string;
	/** The URL of the HTML. */
	url?: string;
	/** Markup repair passes applied before conversion. See {@link NormalizeOptions}. */
	normalize?: NormalizeOptions;
	/**
	 * Declares that the caller owns the HAST tree and extractors may mutate it in place.
	 *
	 * Set automatically when a string is passed. Supply it yourself only when you parsed the
	 * HTML and hold no other reference to the tree: it skips a full structural clone, which is
	 * the single most expensive step on large documents.
	 */
	owned?: boolean;
	/**
	 * Receives what the extractor reports about its result: which extractor ran and, for the
	 * learned extractor, a page confidence. See {@link ExtractionReport}.
	 */
	onExtraction?: (report: ExtractionReport) => void;
};

export const htmlToMdastWithDefault = (
	htmlOrHast: string | Hast,
	defaultExtractors: ExtractorSelectors,
	options?: HtmlToMdastOptions,
): Mdast => {
	const { extractors = defaultExtractors, url: defaultUrl, lang: defaultLang } = options || {};

	const [lang, hast] =
		typeof htmlOrHast === "string"
			? [defaultLang || getLangFromStr(htmlOrHast), parseHtml(htmlOrHast, { fragment: true })]
			: [defaultLang || getLangFromHast(htmlOrHast), htmlOrHast];

	const isOwned = typeof htmlOrHast === "string" || (options?.owned ?? false);
	const url = defaultUrl || getUrlFromHast(hast);

	const ownedHast = isOwned ? hast : cloneHast(hast);
	resolveStreamedContent(ownedHast);
	rescueStructuredEmbeds(ownedHast);
	const extractedHast = runExtractorPipeline(
		{ hast: ownedHast, lang, url, owned: true, report: options?.onExtraction },
		extractors,
	);

	normalizeHast(extractedHast, options?.normalize);

	const mdast = toMdast(extractedHast, {
		handlers: {
			math: mathHandler,
			div: customDivHandler,
			pre: customCodeHandler,
			dl: definitionListHandler,
			sup: supSubHandler("sup"),
			sub: supSubHandler("sub"),
			a: customAHandler({ asText: options?.linkAsText }),
			img: customImgHandler({ hideImage: options?.hideImage }),
			table: customTableHandler({ asText: options?.tableAsText }),
		},
	});

	const hasExtractors = extractors !== false && !(Array.isArray(extractors) && extractors.length === 0);
	return extractMdast(mdast, { pruneExtracted: hasExtractors });
};
