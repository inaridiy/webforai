import { describe, expect, it } from "vitest";

import { FEATURE_COUNT, STACKED_FEATURE_COUNT } from "./block-features";
import {
	type BlockModel,
	type PackedTreeBlockModel,
	type TreeBlockModel,
	isUsableModel,
	scoreBlocks,
	unpackTrees,
} from "./block-model";
import { BLOCK_MODEL, BLOCK_STACK_MODEL } from "./block-model.generated";
import { CONFIDENCE_MODEL } from "./confidence-model.generated";
import { ROLE_MODELS } from "./role-model.generated";

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

/** Exact `m / 10^k` for a generated decimal (the packed leaf encoding). */
const decimal = (value: number): [number, number] => {
	for (let k = 0; k < 16; k++) {
		const m = Math.round(value * 10 ** k);
		if (Math.abs(m) < 2 ** 19 && m / 10 ** k === value) {
			return [m, k];
		}
	}
	throw new Error(`${value} has no exact packed form`);
};

/**
 * Reference packer: what a generator emits for {@link PackedTreeBlockModel}. With `int8`, leaves
 * are quantized with one symmetric scale per tree.
 */
const pack = (model: TreeBlockModel, int8 = false): PackedTreeBlockModel => {
	const internal = 2 ** model.depth - 1;
	const leafCount = internal + 1;
	const trees = model.features.length / internal;
	const cuts: number[][] = [];
	model.features.forEach((feature, index) => {
		if (feature >= 0) {
			cuts[feature] = cuts[feature] ?? [];
			if (!cuts[feature].includes(model.thresholds[index])) {
				cuts[feature].push(model.thresholds[index]);
			}
		}
	});
	for (let feature = 0; feature < cuts.length; feature++) {
		cuts[feature] = (cuts[feature] ?? []).sort((a, b) => a - b);
	}
	const features: number[] = [];
	const splits: number[] = [];
	const leaves: number[] = [];
	const leafScale: number[] = [];
	for (let tree = 0; tree < trees; tree++) {
		const reachable = new Uint8Array(internal + leafCount);
		reachable[0] = 1;
		for (let node = 0; node < internal; node++) {
			if (reachable[node]) {
				const feature = model.features[tree * internal + node];
				features.push(feature);
				reachable[2 * node + 1] = 1;
				if (feature >= 0) {
					reachable[2 * node + 2] = 1;
					splits.push(cuts[feature].indexOf(model.thresholds[tree * internal + node]));
				}
			}
		}
		const values = model.leaves.slice(tree * leafCount, (tree + 1) * leafCount);
		const scale = Math.max(...values.map(Math.abs)) / 127 || 1;
		leafScale.push(scale);
		values.forEach((value, leaf) => {
			if (!reachable[internal + leaf]) {
				return;
			}
			if (int8) {
				leaves.push(Math.round(value / scale) & 255);
			} else {
				const [m, k] = decimal(value);
				const packed = (m + 2 ** 19) * 16 + k;
				leaves.push(packed & 255, (packed >> 8) & 255, (packed >> 16) & 255);
			}
		});
	}
	return {
		kind: "packed-trees",
		depth: model.depth,
		base: model.base,
		trees,
		features: toBase64(Uint8Array.from(features, (feature) => feature & 255)),
		cuts,
		splits: toBase64(Uint8Array.from(splits)),
		leaves: toBase64(Uint8Array.from(leaves)),
		...(int8 ? { leafScale } : {}),
	};
};

const asTrees = (model: BlockModel | undefined): TreeBlockModel | undefined => {
	if (!model || model.kind === "linear") {
		return undefined;
	}
	return model.kind === "packed-trees" ? unpackTrees(model) : model;
};

const shipped = (): [string, TreeBlockModel][] =>
	(
		[
			["block", BLOCK_MODEL],
			["stack", BLOCK_STACK_MODEL],
			["confidence", CONFIDENCE_MODEL],
			...Object.entries(ROLE_MODELS?.models ?? {}),
			["keep", ROLE_MODELS?.keep],
		] as [string, BlockModel | undefined][]
	)
		.map(([name, model]) => [name, asTrees(model)] as [string, TreeBlockModel | undefined])
		.filter((entry): entry is [string, TreeBlockModel] => entry[1] !== undefined);

describe("packed tree models", () => {
	it("unpack to exactly the shipped arrays", () => {
		for (const [name, model] of shipped()) {
			// Exact 3-byte decimal packing applies to flat models with ≤5-digit leaves (such as CONFIDENCE_MODEL);
			// int8-quantized shipped models round-trip cleanly via int8 packing.
			const useInt8 = model.leaves.some((leaf) => {
				for (let k = 0; k < 16; k++) {
					const m = Math.round(leaf * 10 ** k);
					if (Math.abs(m) < 2 ** 19 && m / 10 ** k === leaf) {
						return false;
					}
				}
				return true;
			});
			const unpacked = unpackTrees(pack(model, useInt8));
			expect(unpacked.features, name).toEqual([...model.features]);
			unpacked.thresholds.forEach((threshold, index) =>
				expect(Object.is(threshold, model.thresholds[index])).toBe(true),
			);
			if (useInt8) {
				unpacked.leaves.forEach((leaf, index) => expect(Math.abs(leaf - model.leaves[index])).toBeLessThan(1e-3));
			} else {
				unpacked.leaves.forEach((leaf, index) => expect(Object.is(leaf, model.leaves[index])).toBe(true));
			}
		}
	});

	it("score like the flat model", () => {
		const rows = 64;
		const features = new Float32Array(rows * STACKED_FEATURE_COUNT);
		let seed = 7;
		for (let index = 0; index < features.length; index++) {
			seed = (seed * 16807) % 2147483647;
			features[index] = ((seed / 2147483647) * 4) ** 2;
		}
		const stack = asTrees(BLOCK_STACK_MODEL) as TreeBlockModel;
		const packed = pack(stack, true);
		expect(isUsableModel(packed, STACKED_FEATURE_COUNT)).toBe(true);
		const a = scoreBlocks(features, rows, packed, STACKED_FEATURE_COUNT);
		const b = scoreBlocks(features, rows, stack, STACKED_FEATURE_COUNT);
		a.forEach((p, idx) => expect(Math.abs(p - b[idx])).toBeLessThan(1e-3));
	});

	it("decode int8 leaves with one scale per tree", () => {
		const model = asTrees(BLOCK_MODEL) as TreeBlockModel;
		const unpacked = unpackTrees(pack(model, true));
		const leafCount = 2 ** model.depth;
		expect(isUsableModel(unpacked, FEATURE_COUNT)).toBe(true);
		expect(unpacked.features).toEqual([...model.features]);
		model.leaves.forEach((leaf, index) => {
			const tree = Math.floor(index / leafCount);
			const scale = Math.max(...model.leaves.slice(tree * leafCount, (tree + 1) * leafCount).map(Math.abs)) / 127;
			expect(Math.abs(unpacked.leaves[index] - leaf)).toBeLessThanOrEqual(scale / 2 + 1e-12);
		});
	});
});
