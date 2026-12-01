import type { Nodes as Hast } from "hast";
import type { Nodes as Mdast } from "mdast";
import { DEFAULT_EXTRACTORS } from "./constants";
import { type HtmlToMdastOptions, htmlToMdastWithDefault } from "./html-to-mdast-core";

export type { HtmlToMdastOptions };

/**
 * Converts an HTML string or HAST tree to an MDAST tree.
 *
 * @param htmlOrHast - The HTML string or HAST tree to convert.
 * @param options - {@link HtmlToMdastOptions} to customize the conversion.
 * @returns The MDAST tree.
 *
 * @example
 * ```ts
 * import { htmlToMdast } from "webforai";
 *
 * const html = "<h1>Hello, world!</h1>";
 * const mdast = htmlToMdast(html);
 * ```
 */
export const htmlToMdast = (htmlOrHast: string | Hast, options?: HtmlToMdastOptions): Mdast =>
	htmlToMdastWithDefault(htmlOrHast, DEFAULT_EXTRACTORS, options);
