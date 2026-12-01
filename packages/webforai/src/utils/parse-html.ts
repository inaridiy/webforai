import type { Root } from "hast";

import { PLAYER_RESPONSE_VARIABLE } from "../adapters/sites/youtube";
import { CHALLENGE_PATTERN } from "../detect-client-shell";
import { parseWithHtmlparser2 } from "./parse-html-htmlparser2";
import { isStreamingInstruction } from "./react-streaming";

/**
 * Deepest element nesting kept; deeper elements are unwrapped into their ancestor at this depth.
 *
 * The parser builds arbitrarily deep trees without trouble, but converting and walking them is
 * recursive throughout the unified ecosystem: 2,000 nested `<div>`s exhausted the call stack and
 * the conversion threw. Real pages stay far below this (framework
 * markup rarely passes 60); only text is kept from anything deeper.
 */
export const MAX_ELEMENT_DEPTH = 256;

/** Elements whose boundaries are line breaks; unwrapping one leaves a newline in its place. */
const LINE_ELEMENTS = new Set([
	"p",
	"div",
	"li",
	"tr",
	"td",
	"th",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"br",
	"section",
	"article",
	"pre",
	"blockquote",
]);

/** The start of a script or style element, or of a comment (whose content is not markup). */
const SCRIPT_OR_STYLE_START = /<!--|<(script|style)(?=[\s/>])/gi;

/**
 * Whether a script body read from `from` to `to` leaves the tokenizer in the spec's script data
 * double-escaped state (`<!-- <script>`), where `</script>` is text; `state` carries the escape
 * state (0 plain, 1 escaped, 2 double escaped) and the dashes just read between calls.
 */
const SCRIPT_ESCAPE_TOKEN = /<!--|-->|<(\/?)script[\s/>]/gi;
const scriptDoubleEscaped = (html: string, from: number, to: number, state: { escape: number }): boolean => {
	SCRIPT_ESCAPE_TOKEN.lastIndex = from;
	for (let token = SCRIPT_ESCAPE_TOKEN.exec(html); token && token.index < to; token = SCRIPT_ESCAPE_TOKEN.exec(html)) {
		if (token[0] === "<!--") {
			if (state.escape === 0) {
				state.escape = 1;
			}
			// In `<!-->` the dashes are also the start of `-->`.
			SCRIPT_ESCAPE_TOKEN.lastIndex = token.index + 2;
		} else if (token[0] === "-->") {
			state.escape = 0;
		} else if (token[1] === "" && state.escape === 1) {
			state.escape = 2;
		} else if (token[1] === "/" && state.escape === 2) {
			state.escape = 1;
		}
	}
	return state.escape === 2;
};

/** The closing tag that ends a script body starting at `bodyStart`, as the tokenizer finds it. */
const scriptClose = (html: string, bodyStart: number): RegExpExecArray | null => {
	const closing = CLOSING_TAG.script as RegExp;
	const state = { escape: 0 };
	let scanned = bodyStart;
	closing.lastIndex = bodyStart;
	for (let close = closing.exec(html); close; close = closing.exec(html)) {
		if (!scriptDoubleEscaped(html, scanned, close.index, state)) {
			return close;
		}
		// Inside `<!-- <script>`: this `</script>` returns to the escaped state.
		state.escape = 1;
		scanned = close.index + 1;
		closing.lastIndex = close.index + 1;
	}
	return null;
};

/** Where a comment ends in the tokenizer: `-->` or `--!>`. */
const commentEnd = (html: string, from: number): number => {
	const end = /--!?>/g;
	end.lastIndex = from;
	const match = end.exec(html);
	return match ? match.index + match[0].length : -1;
};

/** Where a script or style body ends: its closing tag, as the HTML tokenizer recognises it. */
const CLOSING_TAG: Record<string, RegExp> = {
	script: /<\/script[\s/>]/gi,
	style: /<\/style[\s/>]/gi,
};

/**
 * The index just past a start tag's `>`, or -1 when the document ends first. Attribute values
 * may contain `>` (MediaWiki's `data-mw` JSON does), so a quoted value after `=` is skipped whole.
 */
const startTagEnd = (html: string, from: number): number => {
	let index = from;
	while (index < html.length) {
		const char = html[index];
		if (char === ">") {
			return index + 1;
		}
		if (char === "=") {
			let value = index + 1;
			while (value < html.length && /\s/.test(html[value] ?? "")) {
				value++;
			}
			const quote = html[value];
			if (quote === '"' || quote === "'") {
				const close = html.indexOf(quote, value + 1);
				if (close < 0) {
					return -1;
				}
				index = close + 1;
				continue;
			}
			index = value;
			continue;
		}
		index++;
	}
	return -1;
};

/**
 * Script bodies something downstream reads: the YouTube adapter's player response, bot-challenge
 * fingerprints, and React's streaming instructions (which say where streamed content belongs).
 */
const isReadScript = (attributes: string, element: string): boolean =>
	/application\/ld\+json/i.test(attributes) ||
	element.includes(PLAYER_RESPONSE_VARIABLE) ||
	CHALLENGE_PATTERN.test(element) ||
	(element.length < 200 && isStreamingInstruction(element));

/** Documents larger than this have their script and style bodies emptied before parsing. */
export const LARGE_DOCUMENT_CHARS = 2_000_000;

/**
 * Empties the script and style bodies conversion never reads, keeping the elements and their
 * attributes.
 *
 * Kept whole: JSON-LD (page metadata), YouTube's player response (its site adapter),
 * bot-challenge scripts (`detectClientShell`'s fingerprints) and React's one-line streaming
 * instructions. Extraction skips script and style
 * content, so the converted Markdown is the same with or without this; what changes is the size
 * of the HTML — a bundled application ships megabytes of inline script. Use it before sending
 * HTML across a process boundary or holding it under a size cap.
 *
 * `parseHtml` applies it to documents past {@link LARGE_DOCUMENT_CHARS} as a memory safety
 * valve: an 11 MB documentation page with 5 MB of inline script exhausted a 128 MB heap during
 * parsing alone. A body ends where the HTML tokenizer ends it, at the first `</script` or
 * `</style` followed by whitespace, `/` or `>`.
 */
export const stripScriptBodies = (html: string): string => {
	// One forward pass: every search starts where the previous one ended, so hostile input
	// (thousands of unclosed tags or quotes) costs O(n), not O(n²).
	const out: string[] = [];
	let copied = 0;
	const start = new RegExp(SCRIPT_OR_STYLE_START);
	for (let match = start.exec(html); match; match = start.exec(html)) {
		if (match[1] === undefined) {
			// A `<script>` inside a comment is text; skip to the comment's end.
			const end = commentEnd(html, match.index + 4);
			if (end < 0) {
				break;
			}
			start.lastIndex = end;
			continue;
		}
		const tag = match[1].toLowerCase();
		const bodyStart = startTagEnd(html, match.index + match[0].length);
		if (bodyStart < 0) {
			break;
		}
		const closing = CLOSING_TAG[tag] as RegExp;
		closing.lastIndex = bodyStart;
		const close = tag === "script" ? scriptClose(html, bodyStart) : closing.exec(html);
		if (!close) {
			// The tokenizer reads everything after an unclosed script or style as its body.
			break;
		}
		const tagEnd = html.indexOf(">", close.index);
		const elementEnd = tagEnd < 0 ? html.length : tagEnd + 1;
		const element = html.slice(match.index, elementEnd);
		const openingTag = html.slice(match.index, bodyStart);
		if (!(tag === "script" && isReadScript(openingTag, element))) {
			out.push(html.slice(copied, bodyStart), html.slice(close.index, elementEnd));
			copied = elementEnd;
		}
		start.lastIndex = elementEnd;
	}
	out.push(html.slice(copied));
	return out.join("");
};

/**
 * Parses HTML into HAST for conversion, as a fragment: `html`, `head` and `body` leave no element.
 *
 * Built from htmlparser2 events (see `parse-html-htmlparser2.ts`) rather than parse5, for speed,
 * with what a Worker needs: no source positions (a position object pair on every node roughly
 * doubles the tree's memory, and nothing in the conversion reads them), bounded nesting (see
 * {@link MAX_ELEMENT_DEPTH}) and, for very large documents, empty script and style bodies (see
 * {@link stripScriptBodies}).
 */
export const parseHtml = (html: string): Root => {
	const source = html.length > LARGE_DOCUMENT_CHARS ? stripScriptBodies(html) : html;
	return parseWithHtmlparser2(source, MAX_ELEMENT_DEPTH, LINE_ELEMENTS);
};
