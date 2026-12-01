import type { Nodes as Hast } from "hast";
import type { ExtractParams, Extractor } from "./types";

export type ExtractorSelector = Extractor | false;
export type ExtractorSelectors = ExtractorSelector | ExtractorSelector[];

/**
 * Runs extractors in sequence without referencing `DEFAULT_EXTRACTORS`, keeping entry points
 * like `webforai/lite` free of the default neural and role model weights.
 */
export const runExtractorPipeline = (params: ExtractParams, extractors: ExtractorSelectors): Hast => {
	const { hast, lang, url, owned, report } = params;
	const list = Array.isArray(extractors) ? extractors : [extractors];

	let current = hast;
	// After the first extractor has run, the tree it returned is ours: every extractor either
	// cloned its input or was told it owned it, so later stages may always mutate in place.
	let currentOwned = owned ?? false;

	for (const extractor of list) {
		if (extractor === false) {
			continue;
		}
		if (typeof extractor !== "function") {
			throw new Error(`Invalid extractor: ${String(extractor)}`);
		}

		current = extractor({ hast: current, lang, url, owned: currentOwned, report });
		currentOwned = true;
	}

	return current;
};
