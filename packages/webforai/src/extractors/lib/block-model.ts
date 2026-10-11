/**
 * Runtime evaluation of the block classifier.
 *
 * Two model shapes are supported, both plain generated arrays: a linear model
 * (logistic regression) and an ensemble of complete binary trees of fixed depth, stored flat —
 * tree `t`'s internal node `i` is at `t * internalCount + i`, its children at `2i+1` and `2i+2`.
 * A tree ensemble may also be generated in the compact {@link PackedTreeBlockModel} form, which
 * is unpacked to the flat arrays once, on first use.
 */

import { FEATURE_COUNT } from "./block-features";

export interface LinearBlockModel {
	kind: "linear";
	/** Weights over raw features in FEATURE_NAMES order; index 0 is the bias. */
	weights: readonly number[];
}

export interface TreeBlockModel {
	kind: "trees";
	depth: number;
	base: number;
	/** Feature index per internal node; -1 always goes left. */
	features: readonly number[];
	/** Go left when `feature <= threshold`. */
	thresholds: readonly number[];
	/** Leaf values, `2^depth` per tree. */
	leaves: readonly number[];
}

/**
 * A {@link TreeBlockModel} in the compact form a generator can emit (about half the minified
 * bytes): only the reachable slots are stored, as base64 bytes. A slot is reachable when its
 * parent is and it is the left child, or the parent splits (feature >= 0); unreachable slots
 * unpack to feature -1, threshold 0 and leaf 0. Slots are listed tree by tree, in index order.
 */
export interface PackedTreeBlockModel {
	kind: "packed-trees";
	depth: number;
	base: number;
	/** Number of trees. */
	trees: number;
	/** Feature of every reachable internal node, int8 (-1 always goes left), base64. */
	features: string;
	/** The distinct thresholds of each feature (index = feature), ascending. */
	cuts: readonly (readonly number[])[];
	/** For every reachable node with feature >= 0, the uint8 index of its threshold in `cuts[feature]`, base64. */
	splits: string;
	/**
	 * Reachable leaves, base64. Without `leafScale`: 3 bytes each, little-endian
	 * `p = (m + 2^19) * 16 + k`, decoding exactly to the decimal `m / 10^k` (k < 16, |m| < 2^19).
	 * With `leafScale`: one int8 per leaf, multiplied by its tree's scale.
	 */
	leaves: string;
	/** One scale per tree when the leaves are int8. */
	leafScale?: readonly number[];
}

export type BlockModel = LinearBlockModel | TreeBlockModel | PackedTreeBlockModel;

const base64Bytes = (data: string): Uint8Array => Uint8Array.from(atob(data), (char) => char.charCodeAt(0));

/** The `index`th packed leaf: int8 times `scale`, or the exact 3-byte decimal without one. */
const leafValue = (bytes: Uint8Array, index: number, scale: number | undefined): number => {
	if (scale !== undefined) {
		const byte = bytes[index];
		return (byte > 127 ? byte - 256 : byte) * scale;
	}
	const packed = bytes[3 * index] | (bytes[3 * index + 1] << 8) | (bytes[3 * index + 2] << 16);
	return ((packed >> 4) - 2 ** 19) / 10 ** (packed & 15);
};

const unpacked = new WeakMap<PackedTreeBlockModel, TreeBlockModel>();

/** The flat arrays of a packed ensemble (see {@link PackedTreeBlockModel}); cached per model. */
export const unpackTrees = (model: PackedTreeBlockModel): TreeBlockModel => {
	const cached = unpacked.get(model);
	if (cached) {
		return cached;
	}
	const internal = 2 ** model.depth - 1;
	const leafCount = internal + 1;
	const features = new Array<number>(model.trees * internal).fill(-1);
	const thresholds = new Array<number>(model.trees * internal).fill(0);
	const leaves = new Array<number>(model.trees * leafCount).fill(0);
	const packedFeatures = new Int8Array(base64Bytes(model.features).buffer);
	const splits = base64Bytes(model.splits);
	const leafBytes = base64Bytes(model.leaves);
	const reachable = new Uint8Array(internal + leafCount);
	let nextFeature = 0;
	let nextSplit = 0;
	let nextLeaf = 0;
	for (let tree = 0; tree < model.trees; tree++) {
		reachable.fill(0);
		reachable[0] = 1;
		for (let node = 0; node < internal; node++) {
			if (!reachable[node]) {
				continue;
			}
			const feature = packedFeatures[nextFeature++];
			features[tree * internal + node] = feature;
			reachable[2 * node + 1] = 1;
			if (feature >= 0) {
				reachable[2 * node + 2] = 1;
				thresholds[tree * internal + node] = model.cuts[feature][splits[nextSplit++]];
			}
		}
		for (let leaf = 0; leaf < leafCount; leaf++) {
			if (!reachable[internal + leaf]) {
				continue;
			}
			leaves[tree * leafCount + leaf] = leafValue(leafBytes, nextLeaf++, model.leafScale?.[tree]);
		}
	}
	const result: TreeBlockModel = { kind: "trees", depth: model.depth, base: model.base, features, thresholds, leaves };
	unpacked.set(model, result);
	return result;
};

const resolve = (model: BlockModel): LinearBlockModel | TreeBlockModel =>
	model.kind === "packed-trees" ? unpackTrees(model) : model;

/** True when a model matches a feature layout of `stride` features. */
export const isUsableModel = (input: BlockModel, stride: number = FEATURE_COUNT): boolean => {
	const model = resolve(input);
	if (model.kind === "linear") {
		return model.weights.length === stride;
	}
	const internal = 2 ** model.depth - 1;
	const trees = model.features.length / internal;
	return (
		Number.isInteger(trees) &&
		trees > 0 &&
		model.thresholds.length === model.features.length &&
		model.leaves.length === trees * (internal + 1) &&
		model.features.every((feature) => feature < stride)
	);
};

/** Probability of each block being main content. */
export const scoreBlocks = (
	features: Float32Array,
	count: number,
	input: BlockModel,
	stride: number = FEATURE_COUNT,
): Float32Array => {
	const model = resolve(input);
	const out = new Float32Array(count);
	if (model.kind === "linear") {
		const { weights } = model;
		for (let index = 0; index < count; index++) {
			const row = index * stride;
			let sum = 0;
			for (let feature = 0; feature < stride; feature++) {
				sum += weights[feature] * features[row + feature];
			}
			out[index] = 1 / (1 + Math.exp(-sum));
		}
		return out;
	}

	const internal = 2 ** model.depth - 1;
	const leafCount = internal + 1;
	const trees = model.features.length / internal;
	const { features: splitFeatures, thresholds, leaves, base } = model;
	for (let index = 0; index < count; index++) {
		const row = index * stride;
		let sum = base;
		for (let tree = 0; tree < trees; tree++) {
			const offset = tree * internal;
			let node = 0;
			while (node < internal) {
				const feature = splitFeatures[offset + node];
				node = feature < 0 || features[row + feature] <= thresholds[offset + node] ? 2 * node + 1 : 2 * node + 2;
			}
			sum += leaves[tree * leafCount + node - internal];
		}
		out[index] = 1 / (1 + Math.exp(-sum));
	}
	return out;
};
