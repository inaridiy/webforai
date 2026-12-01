/**
 * kiwame — main-content extraction by a learned block classifier.
 *
 * "kiwame" is written 極め in Japanese: the appraiser's verdict on a piece of work. It judges every
 * block, taking the craftsman `takumi`'s own choice into account.
 *
 * The page is segmented into text blocks, every block gets a probability of being main content
 * from a logistic model over cheap local features (see `block-features.ts`), and the tree is
 * pruned to the blocks above the threshold — keeping the original element structure, so headings,
 * lists, tables and code convert exactly as before. When the model keeps nothing the heuristic
 * extractor runs instead.
 */

import type { Element, ElementContent, Nodes as Hast, Root, RootContent } from "hast";

import { MetricsCollector, cloneHast, findElement, isElement, walk } from "../../utils/hast-fast";
import {
	FEATURE_COUNT,
	FEATURE_NAMES,
	STACKED_FEATURE_COUNT,
	blockFeatures,
	stackedFeatures,
} from "../lib/block-features";
import { type BlockModel, isUsableModel, scoreBlocks } from "../lib/block-model";
import { BLOCK_MODEL, BLOCK_STACK_MODEL } from "../lib/block-model.generated";
import { BLOCK_TAGS, type BlockFrame, type TextBlock, segmentBlocks } from "../lib/blocks";
import { type ConfidenceInput, confidenceFeatures, scoreConfidence } from "../lib/confidence";
import { CONFIDENCE_MODEL } from "../lib/confidence-model.generated";
import { unwrapLayoutTables } from "../lib/layout-tables";
import { type NeuralModel, isUsableNeuralModel, scoreBlocksNeural } from "../lib/neural-model";
import { REFERENCE_HEADING, cleanContent, stripNonContent } from "../lib/sanitize";
import { takumiSelection } from "../lib/takumi-signal";
import { TERMINATOR_TAIL_FRACTION, isTerminator, truncateTrailingBoilerplate } from "../lib/terminators";
import { pageTitle } from "../lib/title-anchor";
import { extractPageSignals } from "../lib/v4-signals";
import type { ExtractParams, ExtractionReport, Extractor } from "../types";
import { takumiExtractor } from "./takumi";

/**
 * Probability above which a block is kept, tuned together with the model's training settings.
 */
export const DEFAULT_THRESHOLD = 0.5;

export interface KiwameExtractorOptions {
	/** Probability above which a block is kept. Default {@link DEFAULT_THRESHOLD}. */
	threshold?: number;
	/** The block classifier; defaults to the shipped model. */
	model?: BlockModel;
	/** Second stage over context aggregates of the first; `null` disables it. */
	stackModel?: BlockModel | null;
	/** Run the widget clean-up of the heuristic extractor on the result. Default `true`. */
	cleanup?: boolean;
	/** Page-confidence model (see `lib/confidence`); defaults to the shipped one. */
	confidenceModel?: BlockModel;
	/** Evaluation hook: replaces the models' block probabilities when it returns an array. */
	probabilities?: (blocks: TextBlock[]) => Float32Array | undefined;
	/** Apply the keep-rules (code, section headings, lists, tables). Default `true`. */
	postRules?: boolean;
	/** Sequence model averaged with the GBDT (see `lib/neural-model`); `null` disables it. */
	neuralModel?: NeuralModel | null;
	/** Weight of the sequence model in the average. Default {@link NEURAL_WEIGHT}. */
	neuralWeight?: number;
	/** The link-block clean-up spares elements holding a block with at least this probability. Default: `threshold`. */
	cleanupSpare?: number;
	/** Called with the scored page before pruning (the agent extractor reads the dropped blocks here). */
	onScored?: (page: ScoredPage) => void;
}

/** A page as kiwame scored it: blocks, their feature rows and final probabilities. */
export interface ScoredPage {
	blocks: TextBlock[];
	features: Float32Array;
	probabilities: Float32Array;
	threshold: number;
}

const findBody = (hast: Hast): Hast => findElement(hast, (element) => element.tagName === "body") ?? hast;

/**
 * Adds the cells a table needs to stay rectangular: a kept cell keeps its whole row, and a table
 * with any kept row keeps its first row (the header).
 */
const completeTables = (kept: Set<Element>, blocks: TextBlock[]): void => {
	const rows = new Set<Element>();
	const tables = new Set<Element>();
	for (const block of blocks) {
		if (!kept.has(block.owner)) {
			continue;
		}
		const { row, table } = enclosingTable(block.frame);
		if (row) {
			rows.add(row);
		}
		if (table) {
			tables.add(table);
		}
	}
	for (const table of tables) {
		const first = findElement(table, (element) => element.tagName === "tr");
		if (first) {
			rows.add(first);
		}
	}
	for (const block of blocks) {
		const { row } = enclosingTable(block.frame);
		if (row && rows.has(row)) {
			kept.add(block.owner);
		}
	}
	keepAllCells(kept, rows);
};

/**
 * Empty cells hold no block, so pruning would drop them and shift the rest of the row one column
 * left; a kept row keeps every one of its cells.
 */
const keepAllCells = (kept: Set<Element>, rows: Set<Element>): void => {
	for (const row of rows) {
		for (const cell of row.children) {
			if (cell.type === "element" && (cell.tagName === "td" || cell.tagName === "th")) {
				kept.add(cell);
			}
		}
	}
};

/** The nearest `tr` and `table` above a block, stopping at the table. */
const enclosingTable = (start: BlockFrame): { row?: Element; table?: Element } => {
	let row: Element | undefined;
	for (let frame: BlockFrame | undefined = start; frame; frame = frame.parent) {
		const tag = frame.element.tagName;
		if (tag === "tr" && !row) {
			row = frame.element;
		} else if (tag === "table") {
			return { row, table: frame.element };
		}
	}
	return { row };
};

/** Blocks after a heading that decide whether the heading belongs to the content. */
const HEADING_LOOKAHEAD = 3;

/**
 * Keeps section headings that sit inside the kept content.
 *
 * A short heading carries little evidence of its own, so the model is unsure of "Syntax" or
 * "Parameters" even in the middle of an article. A heading is kept when the content after it
 * (within a few blocks) is kept and some kept content precedes it — boilerpipe's rule of attaching
 * titles to the text they introduce. A rail's heading fails the first test, a footer's the second.
 */
const keepSectionHeadings = (kept: Set<Element>, blocks: TextBlock[]): void => {
	let seenKept = false;
	for (let index = 0; index < blocks.length; index++) {
		const block = blocks[index];
		if (kept.has(block.owner)) {
			seenKept = true;
			continue;
		}
		if (!(seenKept && /^h[1-6]$/.test(block.owner.tagName))) {
			continue;
		}
		for (let next = index + 1; next < Math.min(blocks.length, index + 1 + HEADING_LOOKAHEAD); next++) {
			if (/^h[1-6]$/.test(blocks[next].owner.tagName)) {
				break;
			}
			if (kept.has(blocks[next].owner)) {
				kept.add(block.owner);
				break;
			}
		}
	}
};

/** Lowest probability at which a code block inside the content is still kept. */
const CODE_IN_CONTENT_THRESHOLD = 0.2;

/** How far (in blocks) kept content must be on both sides of a code block. */
const CODE_CONTEXT = 6;

/** Below this probability a block is furniture for certain and is not counted in that distance... */
const SURE_FURNITURE = 0.05;

/** ...up to this many blocks away in all. */
const CODE_CONTEXT_SPAN = 24;

/**
 * Keeps code blocks that sit inside the kept content.
 *
 * Documentation puts examples in preview widgets and collapsible frames whose markup looks like
 * page furniture, so the model is unsure of them (0.3–0.45 on shadcn/ui) even between paragraphs it
 * keeps. A code block surrounded by kept content is part of it; one in a rail or footer is not.
 */
const keepCodeInContent = (kept: Set<Element>, blocks: TextBlock[], probabilities: Float32Array): void => {
	const keptIndex = blocks.map((block) => kept.has(block.owner));
	// Blocks the models are sure are furniture do not count towards the distance: MDN puts its
	// "In this article" list between the introduction and the Syntax block in document order.
	const near = (from: number, step: number): boolean => {
		let distance = 0;
		for (let index = from + step; index >= 0 && index < blocks.length; index += step) {
			if (keptIndex[index]) {
				return true;
			}
			if (Math.abs(index - from) > CODE_CONTEXT_SPAN) {
				return false;
			}
			if (probabilities[index] >= SURE_FURNITURE) {
				distance += 1;
				if (distance >= CODE_CONTEXT) {
					return false;
				}
			}
		}
		return false;
	};
	for (const block of blocks) {
		if (
			block.owner.tagName === "pre" &&
			!keptIndex[block.index] &&
			probabilities[block.index] >= CODE_IN_CONTENT_THRESHOLD &&
			near(block.index, -1) &&
			near(block.index, 1)
		) {
			kept.add(block.owner);
		}
	}
};

/** The nearest `dl` above each frame, looked up once per frame however many blocks share it. */
const definitionLists = (): ((block: TextBlock) => Element | undefined) => {
	const known = new Map<BlockFrame, Element | undefined>();
	return (block) => {
		const path: BlockFrame[] = [];
		let list: Element | undefined;
		for (let frame: BlockFrame | undefined = block.frame; frame; frame = frame.parent) {
			if (known.has(frame)) {
				list = known.get(frame);
				break;
			}
			if (frame.element.tagName === "dl") {
				list = frame.element;
				known.set(frame, list);
				break;
			}
			path.push(frame);
		}
		for (const frame of path) {
			known.set(frame, list);
		}
		return list;
	};
};

/**
 * Keeps the term of a definition whose description is kept.
 *
 * A reference page lists parameters as `<dt><code>resource</code></dt><dd>This defines…</dd>`. The
 * term is one word, which the models score below a sentence (0.36–0.45 on MDN's `fetch()`), and
 * without it the description says "this" about nothing. A term goes with the description that
 * follows it; several terms in a row share one. One pass: a run of terms, then the blocks of the
 * same list up to its next term.
 */
const keepDefinitionTerms = (kept: Set<Element>, blocks: TextBlock[]): void => {
	const listOf = definitionLists();
	let index = 0;
	while (index < blocks.length) {
		const list = blocks[index].owner.tagName === "dt" ? listOf(blocks[index]) : undefined;
		if (!list) {
			index += 1;
			continue;
		}
		let termsEnd = index;
		while (termsEnd < blocks.length && blocks[termsEnd].owner.tagName === "dt" && listOf(blocks[termsEnd]) === list) {
			termsEnd += 1;
		}
		let described = false;
		let end = termsEnd;
		// The description: blocks under the same list — or under a list nested in it — up to its next term.
		while (
			end < blocks.length &&
			isWithin(blocks[end], list) &&
			!(blocks[end].owner.tagName === "dt" && listOf(blocks[end]) === list)
		) {
			described ||= kept.has(blocks[end].owner);
			end += 1;
		}
		if (described) {
			for (let term = index; term < termsEnd; term++) {
				kept.add(blocks[term].owner);
			}
		}
		index = Math.max(end, termsEnd);
	}
};

/** Whether `element` is on the block's path to the root. */
const isWithin = (block: TextBlock, element: Element): boolean => {
	for (let frame: BlockFrame | undefined = block.frame; frame; frame = frame.parent) {
		if (frame.element === element) {
			return true;
		}
	}
	return false;
};

/** The `ul`/`ol` a list-item block belongs to, if any. */
const listOf = (block: TextBlock): Element | undefined => {
	if (block.owner.tagName !== "li") {
		return undefined;
	}
	for (let frame = block.frame.parent; frame; frame = frame.parent) {
		const tag = frame.element.tagName;
		if (tag === "ul" || tag === "ol") {
			return frame.element;
		}
	}
	return undefined;
};

/**
 * Keeps link lists the author wrote: one introduced by a sentence ending in a colon, and one
 * under a reference heading ("See also", "参考文献"). They look exactly like navigation, so the
 * heuristic extractor exempts the same two shapes; only lists inside the kept content qualify.
 */
const keepAuthoredLists = (kept: Set<Element>, blocks: TextBlock[]): void => {
	let seenKept = false;
	for (let index = 0; index < blocks.length - 1; index++) {
		const block = blocks[index];
		const introducesList =
			(kept.has(block.owner) && /[:：]\s*$/.test(block.text)) ||
			(seenKept && /^h[1-6]$/.test(block.owner.tagName) && REFERENCE_HEADING.test(block.text.trim()));
		seenKept ||= kept.has(block.owner);
		const list = listOf(blocks[index + 1]);
		if (!(introducesList && list)) {
			continue;
		}
		kept.add(block.owner);
		for (let next = index + 1; next < blocks.length && listOf(blocks[next]) === list; next++) {
			kept.add(blocks[next].owner);
		}
	}
};

/**
 * Removes everything that is not a kept block or an ancestor of one.
 *
 * Inline content belongs to the nearest block-level ancestor and survives only when that block
 * was kept; structural wrappers survive only as the path to kept blocks.
 */
const pruneToBlocks = (element: Element | Root, kept: Set<Element>, ownerKept: boolean): boolean => {
	const isBlock = element.type === "element" && (BLOCK_TAGS.has(element.tagName) || element.tagName === "pre");
	const selfKept = isBlock ? kept.has(element as Element) : ownerKept;
	// Preformatted text is one block: its line `div`s are part of it, never blocks of their own.
	if (element.type === "element" && element.tagName === "pre") {
		return selfKept;
	}
	let keepChildren = false;

	const children: Array<ElementContent | RootContent> = [];
	for (const child of element.children) {
		if (child.type === "element") {
			if (pruneToBlocks(child, kept, selfKept)) {
				children.push(child);
				keepChildren = true;
			}
		} else if (child.type === "text") {
			if (selfKept) {
				children.push(child);
			}
		} else {
			children.push(child);
		}
	}
	element.children = children as typeof element.children;
	return selfKept || keepChildren;
};

/** The kept content has collapsed when the uncertain blocks hold this many times its text... */
const COLLAPSE_RATIO = 5;

/** ...and at least this share of the page's block text. */
const RESCUE_SHARE = 0.3;

/** Lowest probability a block can be rescued at. */
const RESCUE_FLOOR = 0.2;

/** Feature columns marking a block inside page chrome (`nav`, `aside`, `header`, `footer`). */
const CHROME_FEATURES = ["in_nav", "in_aside", "in_header", "in_footer"].map((name) =>
	FEATURE_NAMES.indexOf(name as (typeof FEATURE_NAMES)[number]),
);

/**
 * Lifts the blocks the models were unsure of to the threshold when the kept content has collapsed
 * to a title.
 *
 * On listings and collections (a news tag page, a shop category) every item looks like a teaser
 * of content elsewhere, so the models score each one 0.2–0.45 and keep only the page heading,
 * although the items are the page. When the uncertain blocks (at least {@link RESCUE_FLOOR}, not
 * in page chrome) hold several times the kept text and a large share of the page, they are kept
 * too. Lifting the probabilities, rather than adding to the kept set, keeps every later reader of
 * the scores — the keep rules, the agent's link sections — in agreement about what was kept.
 */
const liftCollapsed = (
	blocks: TextBlock[],
	features: Float32Array,
	probabilities: Float32Array,
	threshold: number,
	enabled: boolean,
): Float32Array => {
	if (!enabled) {
		return probabilities;
	}
	const inChrome = (block: TextBlock): boolean =>
		CHROME_FEATURES.some((feature) => features[block.index * FEATURE_COUNT + feature] > 0);
	const uncertainBlocks: TextBlock[] = [];
	let total = 0;
	let kept = 0;
	let uncertain = 0;
	for (const block of blocks) {
		const length = block.text.length;
		total += length;
		const probability = probabilities[block.index];
		if (probability >= threshold) {
			kept += length;
		} else if (probability >= RESCUE_FLOOR && !inChrome(block)) {
			uncertain += length;
			uncertainBlocks.push(block);
		}
	}
	if (kept === 0 || uncertain < kept * COLLAPSE_RATIO || uncertain < total * RESCUE_SHARE) {
		return probabilities;
	}
	const lifted = probabilities.slice();
	for (const block of uncertainBlocks) {
		lifted[block.index] = threshold;
	}
	return lifted;
};

/** Weight of the sequence model when averaged with the GBDT, chosen with the threshold. */
export const NEURAL_WEIGHT = 0.6;

const blend = (
	blocks: TextBlock[],
	features: Float32Array,
	gbdt: Float32Array,
	model: NeuralModel | null,
	weight: number,
): Float32Array => {
	if (!model) {
		return gbdt;
	}
	const neural = scoreBlocksNeural(blocks, features, FEATURE_COUNT, model);
	const out = new Float32Array(gbdt.length);
	for (let index = 0; index < out.length; index++) {
		out[index] = weight * neural[index] + (1 - weight) * gbdt[index];
	}
	return out;
};

/**
 * Scores blocks with a provided neural model (or GBDT only when `neural` is null).
 */
export const scoreKiwameBlocksWith = (
	blocks: TextBlock[],
	features: Float32Array,
	neural: NeuralModel | null,
): Float32Array => {
	const stage2 =
		BLOCK_STACK_MODEL && isUsableModel(BLOCK_STACK_MODEL, STACKED_FEATURE_COUNT) ? BLOCK_STACK_MODEL : null;
	const usableNeural = neural && isUsableNeuralModel(neural, FEATURE_COUNT) ? neural : null;
	return blend(blocks, features, scoreTwoStage(blocks, features, BLOCK_MODEL, stage2), usableNeural, NEURAL_WEIGHT);
};

const scoreTwoStage = (
	blocks: TextBlock[],
	features: Float32Array,
	model: BlockModel,
	stackModel: BlockModel | null | undefined,
): Float32Array => {
	const scored = scoreBlocks(features, blocks.length, model, FEATURE_COUNT);
	if (!stackModel) {
		return scored;
	}
	return scoreBlocks(stackedFeatures(blocks, features, scored), blocks.length, stackModel, STACKED_FEATURE_COUNT);
};

const enclosingFigure = (frame: BlockFrame | undefined): Element | undefined => {
	for (let current = frame; current; current = current.parent) {
		if (current.element.tagName === "figure") {
			return current.element;
		}
	}
	return undefined;
};

/** Keeps captions (`<figcaption>` or short `<p>`) inside a `<figure>` that holds a kept block. */
const keepFigureCaptions = (kept: Set<Element>, blocks: TextBlock[]): void => {
	const keptFigures = new Set<Element>();
	for (const block of blocks) {
		if (!kept.has(block.owner)) {
			continue;
		}
		const fig = enclosingFigure(block.frame);
		if (fig) {
			keptFigures.add(fig);
		}
	}
	if (keptFigures.size === 0) {
		return;
	}
	for (const block of blocks) {
		if (kept.has(block.owner)) {
			continue;
		}
		const tag = block.owner.tagName;
		if (tag !== "figcaption" && tag !== "p") {
			continue;
		}
		const fig = enclosingFigure(block.frame);
		if (
			fig &&
			keptFigures.has(fig) &&
			block.text.length <= 400 &&
			!enclosingTable(block.frame).table &&
			(block.text.length === 0 || block.linkChars < block.text.length * 0.7)
		) {
			kept.add(block.owner);
		}
	}
};

const applyKeepRules = (
	kept: Set<Element>,
	blocks: TextBlock[],
	probabilities: Float32Array,
	enabled: boolean,
): void => {
	if (!enabled) {
		return;
	}
	keepCodeInContent(kept, blocks, probabilities);
	keepDefinitionTerms(kept, blocks);
	keepFigureCaptions(kept, blocks);
	keepSectionHeadings(kept, blocks);
	keepAuthoredLists(kept, blocks);
	completeTables(kept, blocks);
};

const inAsideOrNav = (block: TextBlock): boolean => {
	for (let frame: BlockFrame | undefined = block.frame; frame; frame = frame.parent) {
		const tag = frame.element.tagName;
		if (tag === "aside" || tag === "nav") {
			return true;
		}
	}
	return false;
};

const isDroppedTailTerminator = (blocks: TextBlock[], idx: number, kept: Set<Element>): boolean => {
	const block = blocks[idx];
	if (isTerminator(block.owner.tagName, block.text, true)) {
		return true;
	}
	return (
		/^h[1-6]$/.test(block.owner.tagName) &&
		!inAsideOrNav(block) &&
		isTerminator(block.owner.tagName, block.text, false) &&
		idx + 1 < blocks.length &&
		!kept.has(blocks[idx + 1].owner)
	);
};

/**
 * Page-end wording the models dropped ("Powered by …", "Was this page helpful?") still ends the
 * content: kept blocks after the first one in the tail of the kept text are dropped too. Dropped
 * tail section headings ("Related articles", "Comments") outside `<aside>`/`<nav>` also cut when
 * they sit past the tail boundary and are followed by dropped items.
 */
const cutAtDroppedTerminator = (kept: Set<Element>, blocks: TextBlock[], enabled: boolean): void => {
	if (!enabled) {
		return;
	}
	let total = 0;
	for (const block of blocks) {
		if (kept.has(block.owner)) {
			total += block.text.length;
		}
	}
	const tailStart = total * TERMINATOR_TAIL_FRACTION;
	let passed = 0;
	for (let idx = 0; idx < blocks.length; idx++) {
		const block = blocks[idx];
		if (kept.has(block.owner)) {
			passed += block.text.length;
			continue;
		}
		if (passed > 0 && passed >= tailStart && isDroppedTailTerminator(blocks, idx, kept)) {
			for (const later of blocks) {
				if (later.index > block.index) {
					kept.delete(later.owner);
				}
			}
			return;
		}
	}
};

/** Elements holding a block the model is sure of: the widget clean-up leaves them alone. */
const spareSet = (
	blocks: TextBlock[],
	probabilities: Float32Array,
	threshold: number | undefined,
): Set<Element> | undefined => {
	if (threshold === undefined) {
		return undefined;
	}
	const spare = new Set<Element>();
	for (const block of blocks) {
		if (probabilities[block.index] >= threshold) {
			for (let frame: BlockFrame | undefined = block.frame; frame; frame = frame.parent) {
				spare.add(frame.element);
			}
		}
	}
	return spare;
};

/** The extraction report: which extractor ran and the page confidence. */
const report = (input: ConfidenceInput, model: BlockModel | undefined): ExtractionReport => ({
	extractor: input.fellBack ? "takumi" : "kiwame",
	confidence: scoreConfidence(confidenceFeatures(input), model),
});

export const createKiwameExtractor = (options: KiwameExtractorOptions = {}): Extractor => {
	const {
		threshold = DEFAULT_THRESHOLD,
		model = BLOCK_MODEL,
		cleanup = true,
		confidenceModel = CONFIDENCE_MODEL,
		postRules = true,
	} = options;
	const stackModel = options.stackModel === undefined ? BLOCK_STACK_MODEL : options.stackModel;
	const usable = isUsableModel(model);
	const stackUsable = stackModel ? isUsableModel(stackModel, STACKED_FEATURE_COUNT) : false;
	const stage2 = stackUsable ? stackModel : null;
	const neuralOption = options.neuralModel ?? null;
	const neural = isUsableNeuralModel(neuralOption ?? undefined, FEATURE_COUNT) ? (neuralOption as NeuralModel) : null;
	const neuralWeight = options.neuralWeight ?? NEURAL_WEIGHT;

	return (params: ExtractParams): Hast => {
		if (!usable) {
			return takumiExtractor(params);
		}

		const { hast, lang, owned } = params;
		const title = pageTitle(hast);
		const signals = extractPageSignals(hast, params.url);
		const body = owned ? findBody(hast) : cloneHast(findBody(hast));
		stripNonContent(body);

		const blocks = segmentBlocks(body);
		if (blocks.length === 0 || !(isElement(body) || body.type === "root")) {
			return body;
		}

		const collector = new MetricsCollector();
		const takumiKept = takumiSelection(body, lang, params.url);
		const features = blockFeatures({ root: body, blocks, collector, lang, takumiKept, title, signals });
		const scored =
			options.probabilities?.(blocks) ??
			blend(blocks, features, scoreTwoStage(blocks, features, model, stage2), neural, neuralWeight);
		const probabilities = liftCollapsed(blocks, features, scored, threshold, postRules);

		const kept = new Set<Element>();
		for (const block of blocks) {
			if (probabilities[block.index] >= threshold) {
				kept.add(block.owner);
			}
		}
		options.onScored?.({ blocks, features, probabilities, threshold });
		const fellBack = kept.size === 0;
		params.report?.(report({ blocks, probabilities: scored, threshold, takumiKept, fellBack }, confidenceModel));
		if (fellBack) {
			return takumiExtractor({ hast: body, lang, url: params.url, owned: true });
		}

		applyKeepRules(kept, blocks, probabilities, postRules);
		cutAtDroppedTerminator(kept, blocks, cleanup);
		pruneToBlocks(body, kept, false);
		unwrapLayoutTables(body);
		if (!cleanup) {
			return body;
		}
		// A form that survived pruning holds kept content — ASP.NET wraps the whole page in one —
		// so it is a container here, not the widget the clean-up removes.
		walk(body, (node) => {
			if (isElement(node) && (node.tagName === "form" || node.tagName === "fieldset")) {
				node.tagName = "div";
			}
		});
		// As in the heuristic extractor: the first tail-positioned terminator ("Related articles",
		// "Was this page helpful?") ends the content, whatever the models scored after it.
		truncateTrailingBoilerplate(body);
		return cleanContent(
			body,
			new MetricsCollector(),
			spareSet(blocks, probabilities, options.cleanupSpare ?? threshold),
		);
	};
};
