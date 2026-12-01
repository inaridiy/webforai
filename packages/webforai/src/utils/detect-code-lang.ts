/* 
This code is derived from speed-highlight (https://github.com/speed-highlight/core),
which is licensed under the CC0 1.0 Universal License.
It was a very good simple code language selection algorithm and will be used. Thank you!
*/

/** JavaScript's line terminators: what `.` does not match and where `^` matches with the `m` flag. */
const EOL = "\\n\\r\\u2028\\u2029";

/** A tag as the original `/<\/?[a-z-]+[^\n>]*>/g` counted it, without retrying every `<` of a line that has no `>` left. */
const tags = (code: string): number => countGroup(code, /<\/?[a-z-]+[^\n>]*(>)?/g);

/**
 * Lines with a `[` followed by a `]`, as `/\[.*\](.*)/g` counted them (its greedy match runs to
 * the end of the line), without rescanning the line from every `[`.
 */
const links = (code: string): number => countGroup(code, new RegExp(`\\[[^\\]${EOL}]*(\\][^${EOL}]*)?`, "g"));

/** Matches of `pattern` whose first group took part: the others only skip what cannot match. */
function countGroup(code: string, pattern: RegExp): number {
	let count = 0;
	for (const match of code.matchAll(pattern)) {
		if (match[1] !== undefined) {
			count++;
		}
	}
	return count;
}

const MODULE_STARTS = /import |export \*|export const|const /g;
const MODULE_STARTS_NO_AWAIT = /import |export \*|export const/g;

/** {@link moduleSyntax} on one line. */
const moduleSyntaxInLine = (line: string, starts: RegExp): number => {
	let count = 0;
	// The greedy `.*` reaches the last ` from` (or ` = await`) after the keyword, if any.
	const ends: Record<string, [number, number]> = {
		"import ": [line.lastIndexOf(" from"), 5],
		"const ": [line.lastIndexOf(" = await"), 8],
	};
	starts.lastIndex = 0;
	for (let match = starts.exec(line); match; match = starts.exec(line)) {
		const end = ends[match[0]];
		if (!end) {
			count++; // `export *` or `export const`
		} else if (end[0] >= match.index + match[0].length) {
			count++;
			starts.lastIndex = end[0] + end[1];
		} else {
			starts.lastIndex = match.index + 1;
		}
	}
	return count;
};

/**
 * Matches of `/(import .* from|export \*|export const|const .* = await)/g` (or without the last
 * alternative), counted line by line: the regex rescanned the rest of the line from every
 * `import ` or `const ` that had no ` from` or ` = await` after it.
 */
const moduleSyntax =
	(withAwait: boolean) =>
	(code: string): number => {
		const starts = withAwait ? MODULE_STARTS : MODULE_STARTS_NO_AWAIT;
		let count = 0;
		for (const line of code.split(/[\n\r\u2028\u2029]/)) {
			count += moduleSyntaxInLine(line, starts);
		}
		return count;
	};

type Feature = readonly [RegExp | ((code: string) => number), number];

//TODO: Add more languages and improve the algorithm
// Every pattern runs in time linear in the code: a pattern that backtracks over the rest of a
// line, or over a run of blank lines, from each place it starts made a large block quadratic.
const languages: readonly (readonly [string, ...Feature[]])[] = [
	["bash", [/#!(\/usr)?\/bin\/bash/g, 500], [/\b(if|elif|then|fi|echo)\b|\$/g, 10]],
	["html", [tags, 10], [/^\s+<!DOCTYPE\s+html/g, 500]],
	["http", [/^(GET|HEAD|POST|PUT|DELETE|PATCH|HTTP)\b/g, 500]],
	[
		"ts",
		[moduleSyntax(true), 400],
		[
			/\b(console|await|async|function|undefined|export|import|this|class|for|let|const|map|join|require|implements|interface|namespace)\b/g,
			10,
		],
	],
	[
		"tsx",
		[moduleSyntax(false), 400],
		[/\b(react|next|FC)\b/g, 200],
		[
			/\b(console|await|async|function|export|undefined|import|this|class|for|let|const|map|join|require|implements|interface)\b/g,
			10,
		],
	],
	["py", [/\b(def|print|class|and|or|lambda)\b/g, 10]],
	["sql", [/\b(SELECT|INSERT|FROM)\b/g, 50]],
	["pl", [/#!(\/usr)?\/bin\/perl/g, 500], [/\b(use|print)\b|\$/g, 10]],
	["lua", [/#!(\/usr)?\/bin\/lua/g, 500]],
	["make", [/\b(ifneq|endif|if|elif|then|fi|echo|.PHONY|^[a-z]+ ?:$)\b|\$/gm, 10]],
	["uri", [/https?:|mailto:|tel:|ftp:/g, 30]],
	["css", [/^(@import|@page|@media|(\.|#)[a-z]+)/gm, 20]],
	["diff", [/^[+><-]/gm, 10], [/^@@ ?[-+,0-9 ]+ ?@@/gm, 25]],
	["md", [/^(>|\t\*|\t\d+.)/gm, 10], [links, 10]],
	["docker", [/^(FROM|ENTRYPOINT|RUN)/gm, 500]],
	["xml", [tags, 10], [/^<\?xml/g, 500]],
	["c", [/#include\b|\bprintf\s+\(/g, 100]],
	// `/^\s+(use|fn|mut|match)\b/gm`: indented on its line, or at the start of a line after a blank one.
	["rs", [new RegExp(`(?:^[^\\S${EOL}]+|^[^\\S${EOL}]*[${EOL}])(use|fn|mut|match)\\b`, "gm"), 100]],
	["go", [/\b(func|fmt|package)\b/g, 100]],
	["java", [/^import\s+java/gm, 500]],
	["asm", [/^(section|global main|extern|\t(call|mov|ret))/gm, 100]],
	["css", [/^(@import|@page|@media|(\.|#)[a-z]+)/gm, 20]],
	["json", [/\b(true|false|null|\{})\b|\"[^"]+\":/g, 10]],
	// `/^(\s+)?[a-z][a-z0-9]*:/gim`: a key is first on its line whichever blank line the match began on.
	["yaml", [new RegExp(`^[^\\S${EOL}]*[a-z][a-z0-9]*:`, "gim"), 10]],
];

/**
 * Score a guess must reach before it is written as the fence's language.
 *
 * A wrong info string is worse than none: renderers highlight JavaScript as Bash or TypeScript
 * as HTML, and downstream readers trust the label. Keyword counts add up on any long block (ten
 * `const`s and the snippet "is" TypeScript, a few `<tr>`s in JSX and it "is" HTML), so only a
 * score that a decisive signal produces — a shebang, an `import … from`, a `<!DOCTYPE html>`,
 * a Dockerfile `FROM` — or an overwhelming number of weak ones is accepted.
 */
const MIN_CONFIDENT_SCORE = 400;

/** How much of a block the guess reads. */
const MAX_SAMPLE = 8192;

/**
 * Guesses a code block's language from its content, for blocks whose markup declares none.
 *
 * @returns The language, or `undefined` when no guess is confident enough; the caller then
 *   writes a fence without an info string.
 */
export const detectLanguage = (code: string): string | undefined => {
	// The opening of a block decides its language; reading only that much bounds the work on a
	// huge block (every pattern above is also linear on its own).
	const sample = code.length > MAX_SAMPLE ? code.slice(0, MAX_SAMPLE) : code;
	return languages
		.map(
			([lang, ...features]) =>
				[
					lang,
					features.reduce(
						(acc, [match, score]) =>
							acc + (typeof match === "function" ? match(sample) : [...sample.matchAll(match)].length) * score,
						0,
					),
				] as const,
		)
		.filter(([_, score]) => score >= MIN_CONFIDENT_SCORE)
		.sort((a, b) => b[1] - a[1])[0]?.[0];
};
