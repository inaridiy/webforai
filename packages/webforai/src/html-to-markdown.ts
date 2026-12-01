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
 *
 * Useful when the metadata is wanted as data rather than as front matter — for indexing, or to
 * decide what to do with a page before converting it.
 *
 * @param htmlOrHast - The HTML string or HAST tree to convert.
 * @param options - {@link HtmlToMarkdownOptions} to customize the conversion.
 *
 * @example
 * ```ts
 * import { htmlToMarkdownWithMetadata } from "webforai";
 *
 * const { markdown, metadata } = htmlToMarkdownWithMetadata(html, { url });
 * console.log(metadata.title, metadata.author);
 * ```
 */
export const htmlToMarkdownWithMetadata = (
	htmlOrHast: string | Hast,
	options?: HtmlToMarkdownOptions,
): HtmlToMarkdownResult => htmlToMarkdownWithMetadataUsing(htmlOrHast, DEFAULT_EXTRACTORS, options);

/**
 * Converts HTML or HAST to a Markdown string.
 *
 * @param htmlOrHast - The HTML string or HAST tree to convert.
 * @param options - {@link HtmlToMarkdownOptions} to customize the conversion.
 * @returns The Markdown string.
 *
 * @example
 * ```ts
 * import { htmlToMarkdown } from "webforai";
 *
 * const html = "<h1>Hello, world!</h1>";
 * const markdown = htmlToMarkdown(html);
 *
 * console.log(markdown); // Output: "# Hello, world!"
 * ```
 */
export const htmlToMarkdown = (htmlOrHast: string | Hast, options?: HtmlToMarkdownOptions): string =>
	htmlToMarkdownWithMetadata(htmlOrHast, options).markdown;
