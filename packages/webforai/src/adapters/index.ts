import type { Nodes as Hast } from "hast";

import { stripNonContent } from "../extractors/lib/sanitize";
import { MetricsCollector, cloneHast } from "../utils/hast-fast";
import { buildPageSignature } from "./registry";
import { amazonAdapter } from "./sites/amazon";
import { DECLARATIVE_ADAPTERS } from "./sites/declarative";
import { hackernewsAdapter } from "./sites/hackernews";
import { youtubeAdapter } from "./sites/youtube";
import type { AdapterContext, SiteAdapter } from "./types";

/**
 * Built-in adapters, in priority order.
 *
 * Host-specific adapters come first so that a site with its own entry is not claimed by a
 * generic documentation-framework fingerprint that would also match it.
 */
export const BUILTIN_ADAPTERS: SiteAdapter[] = [
	youtubeAdapter,
	hackernewsAdapter,
	amazonAdapter,
	...DECLARATIVE_ADAPTERS,
];

export const adapterById = (id: string): SiteAdapter | undefined =>
	BUILTIN_ADAPTERS.find((adapter) => adapter.id === id);

/** Text an adapter must produce before its result is preferred over generic extraction. */
const MIN_ADAPTER_TEXT = 40;

const tryAdapter = (adapter: SiteAdapter, context: AdapterContext): Hast | undefined => {
	// Always clone per candidate when multiple adapters may match so a declining adapter never
	// mutates the tree seen by a subsequent adapter or generic extraction.
	const target: AdapterContext = { ...context, hast: cloneHast(context.hast), owned: true };
	let extracted: Hast | undefined;
	try {
		extracted = adapter.extract(target);
	} catch {
		return undefined;
	}
	if (!extracted) {
		return undefined;
	}
	stripNonContent(extracted);
	return new MetricsCollector().textLength(extracted) >= MIN_ADAPTER_TEXT ? extracted : undefined;
};

/**
 * Runs matching adapters in priority order (host matches first, then platform fingerprints),
 * falling through to the next candidate if an earlier adapter declines or produces too little text.
 */
export const runAdapters = (context: AdapterContext, adapters: SiteAdapter[] = BUILTIN_ADAPTERS): Hast | undefined => {
	const tried = new Set<SiteAdapter>();

	// 1. Host-matched adapters first (cheap string check).
	for (const adapter of adapters) {
		let matched = false;
		try {
			matched = adapter.matches(context);
		} catch {
			matched = false;
		}
		if (!matched) {
			continue;
		}
		tried.add(adapter);
		const result = tryAdapter(adapter, context);
		if (result) {
			return result;
		}
	}

	// 2. Fingerprint-matched adapters (built once lazily).
	const withSignature: AdapterContext = {
		...context,
		signature: context.signature ?? buildPageSignature(context.hast),
	};
	for (const adapter of adapters) {
		if (tried.has(adapter)) {
			continue;
		}
		let matched = false;
		try {
			matched = adapter.matchesFingerprint?.(withSignature) ?? false;
		} catch {
			matched = false;
		}
		if (!matched) {
			continue;
		}
		const result = tryAdapter(adapter, withSignature);
		if (result) {
			return result;
		}
	}

	return undefined;
};

// biome-ignore lint/performance/noBarrelFile: module index
export {
	buildPageSignature,
	defineSelectorAdapter,
	removeAll,
	resolveAdapter,
	selectFirst,
} from "./registry";
export { amazonAdapter } from "./sites/amazon";
export { DECLARATIVE_ADAPTERS } from "./sites/declarative";
export { hackernewsAdapter } from "./sites/hackernews";
export { youtubeAdapter, youtubeCaptionTracks, type CaptionTrack } from "./sites/youtube";
export type { AdapterContext, PageSignature, SelectorAdapterSpec, SiteAdapter } from "./types";
