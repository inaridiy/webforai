/**
 * kiwame — main-content extraction by a learned block classifier (GBDT + neural sequence model).
 */

import type { TextBlock } from "../lib/blocks";
import { NEURAL_MODEL } from "../lib/neural-model.generated";
import type { Extractor } from "../types";
import {
	DEFAULT_THRESHOLD,
	type KiwameExtractorOptions,
	NEURAL_WEIGHT,
	type ScoredPage,
	createKiwameExtractor as createKiwameCoreExtractor,
	scoreKiwameBlocksWith,
} from "./kiwame-core";

export { DEFAULT_THRESHOLD, NEURAL_WEIGHT, type KiwameExtractorOptions, type ScoredPage };

/**
 * kiwame's block probabilities with the shipped models (both GBDT stages averaged with the
 * sequence model), for tooling that needs them without extracting.
 */
export const scoreKiwameBlocks = (blocks: TextBlock[], features: Float32Array): Float32Array =>
	scoreKiwameBlocksWith(blocks, features, NEURAL_MODEL ?? null);

export const createKiwameExtractor = (options: KiwameExtractorOptions = {}): Extractor =>
	createKiwameCoreExtractor({
		...options,
		neuralModel: options.neuralModel === undefined ? NEURAL_MODEL : options.neuralModel,
	});

/** The learned extractor with the shipped model. */
export const kiwameExtractor: Extractor = /* @__PURE__ */ createKiwameExtractor();
