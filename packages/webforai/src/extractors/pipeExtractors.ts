import type { Nodes as Hast } from "hast";
import { DEFAULT_EXTRACTORS } from "../constants";
import { type ExtractorSelector, type ExtractorSelectors, runExtractorPipeline } from "./run-extractors";
import type { ExtractParams } from "./types";

export type { ExtractorSelector, ExtractorSelectors };

/**
 * Runs extractors in sequence, feeding each one the previous one's output.
 *
 * `false` entries are skipped, so callers can toggle a stage without rebuilding the array.
 */
export const pipeExtractors = (params: ExtractParams, extractors: ExtractorSelectors = DEFAULT_EXTRACTORS): Hast =>
	runExtractorPipeline(params, extractors);
