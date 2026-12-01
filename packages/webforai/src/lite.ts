/**
 * Lightweight entry point: full Markdown conversion, site adapters, and the learned GBDT
 * extractor without the neural sequence model or agent role model weights. Designed for strict
 * bundle-size budgets.
 */

import type { Nodes as Hast } from "hast";
import type { Nodes as Mdast } from "mdast";

import { runAdapters } from "./adapters";
import { createKiwameExtractor } from "./extractors/presets/kiwame-core";
import type { ExtractParams, Extractor } from "./extractors/types";
import {
	type HtmlToMarkdownOptions,
	type HtmlToMarkdownResult,
	htmlToMarkdownWithMetadataUsing,
} from "./html-to-markdown-core";
import { type HtmlToMdastOptions, htmlToMdastWithDefault } from "./html-to-mdast-core";

const liteKiwame = /* @__PURE__ */ createKiwameExtractor({ neuralModel: null });

export const liteExtractor: Extractor = (params: ExtractParams): Hast => {
	const extracted = runAdapters({ hast: params.hast, url: params.url, lang: params.lang });
	if (extracted) {
		params.report?.({ extractor: "adapter" });
		return extracted;
	}
	return liteKiwame(params);
};

export const htmlToMdast = (htmlOrHast: string | Hast, options?: HtmlToMdastOptions): Mdast =>
	htmlToMdastWithDefault(htmlOrHast, liteExtractor, options);

export const htmlToMarkdownWithMetadata = (
	htmlOrHast: string | Hast,
	options?: HtmlToMarkdownOptions,
): HtmlToMarkdownResult => htmlToMarkdownWithMetadataUsing(htmlOrHast, liteExtractor, options);

export const htmlToMarkdown = (htmlOrHast: string | Hast, options?: HtmlToMarkdownOptions): string =>
	htmlToMarkdownWithMetadata(htmlOrHast, options).markdown;

export type { HtmlToMarkdownOptions, HtmlToMarkdownResult, HtmlToMdastOptions };
