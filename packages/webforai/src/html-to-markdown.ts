import type { Nodes as Hast } from "hast";
import { DEFAULT_EXTRACTORS } from "./constants";
import {
	type HtmlToMarkdownOptions,
	type HtmlToMarkdownResult,
	headingTitle,
	htmlToMarkdownWithMetadataUsing,
} from "./html-to-markdown-core";

export { headingTitle };
export type { HtmlToMarkdownOptions, HtmlToMarkdownResult };

/**
 * Converts HTML or HAST to Markdown, also returning the page's metadata.
 */
export const htmlToMarkdownWithMetadata = (
	htmlOrHast: string | Hast,
	options?: HtmlToMarkdownOptions,
): HtmlToMarkdownResult => htmlToMarkdownWithMetadataUsing(htmlOrHast, DEFAULT_EXTRACTORS, options);

/**
 * Converts HTML or HAST to a Markdown string.
 */
export const htmlToMarkdown = (htmlOrHast: string | Hast, options?: HtmlToMarkdownOptions): string =>
	htmlToMarkdownWithMetadata(htmlOrHast, options).markdown;
