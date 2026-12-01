import type { Element, Nodes as Hast } from "hast";
import { select, selectAll } from "hast-util-select";

import { type SelectAll, createSelectorAdapter, removeAllWith } from "./registry";
import type { SelectorAdapterSpec, SiteAdapter } from "./types";

/**
 * The public selector helpers, on hast-util-select's full CSS support for caller-supplied
 * selectors. Kept apart from `registry.ts` so that only programs using them load hast-util-select:
 * built-in adapters run on the internal engine (`utils/selector.ts`).
 */
const fullCss: SelectAll = (selector, root) => selectAll(selector, root);

/**
 * Compiles a declarative spec into a runnable adapter.
 *
 * The compiled adapter clones nothing: `extract` is called with a tree the pipeline already owns,
 * and removal happens in place on the selected container.
 */
export const defineSelectorAdapter = (spec: SelectorAdapterSpec): SiteAdapter => createSelectorAdapter(spec, fullCss);

/** Removes every node matching any of `selectors` from `root`, in place. */
export const removeAll = (root: Element | Hast, selectors: string[] | undefined): void =>
	removeAllWith(fullCss, root, selectors);

/** Convenience wrapper for adapters that need a single element. */
export const selectFirst = (root: Hast, selectors: string[]): Element | undefined => {
	for (const selector of selectors) {
		const found = select(selector, root);
		if (found) {
			return found;
		}
	}
	return undefined;
};
