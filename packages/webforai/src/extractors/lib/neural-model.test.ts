import { fromHtml } from "hast-util-from-html";
import { describe, expect, it } from "vitest";

import { MetricsCollector } from "../../utils/hast-fast";
import { FEATURE_COUNT, blockFeatures } from "./block-features";
import { segmentBlocks } from "./blocks";
import { type NeuralModel, type NeuralModelV4, type QuantizedMatrix, scoreBlocksNeural } from "./neural-model";
import { NEURAL_MODEL } from "./neural-model.generated";

const page = `<html><body>
	<nav><a href="/">Home</a><a href="/a">About</a><a href="/b">Blog</a></nav>
	<article><h1>Title of the story</h1>
	<p>First paragraph of the story, with enough words to read like prose.</p>
	<p>Second paragraph, which goes on about the same subject for a while longer.</p></article>
	<footer>© Example · <a href="/privacy">Privacy</a></footer>
</body></html>`;

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const fromBase64 = (data: string): Uint8Array => Uint8Array.from(atob(data), (char) => char.charCodeAt(0));

/** Reference packer for string scales: 3 bytes per row, `m * 16 + k`, exact for the generated decimals. */
const packScales = (scales: number[]): string => {
	const bytes: number[] = [];
	for (const scale of scales) {
		const k = [...Array(16).keys()].find((digits) => {
			const m = Math.round(scale * 10 ** digits);
			return m < 2 ** 20 && m / 10 ** digits === scale;
		});
		if (k === undefined) {
			throw new Error(`${scale} has no exact packed form`);
		}
		const packed = Math.round(scale * 10 ** k) * 16 + k;
		bytes.push(packed & 255, (packed >> 8) & 255, (packed >> 16) & 255);
	}
	return toBase64(Uint8Array.from(bytes));
};

/** Unpacks string scales (`m * 16 + k`, 3 bytes per row) back into decimal numbers. */
const unpackScales = (scale: number[] | string): number[] => {
	if (Array.isArray(scale)) {
		return scale;
	}
	const bytes = fromBase64(scale);
	const out: number[] = [];
	for (let i = 0; i < bytes.length; i += 3) {
		const packed = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16);
		out.push((packed >> 4) / 10 ** (packed & 15));
	}
	return out;
};

/** Requantizes one int8 matrix to int4 per row (reference for `bits: 4`); leaves int4 matrices as-is. */
const toInt4 = (matrix: QuantizedMatrix): QuantizedMatrix => {
	if (matrix.bits === 4) {
		return matrix;
	}
	const bytes = new Int8Array(fromBase64(matrix.data).buffer);
	const scales = unpackScales(matrix.scale);
	const packed = new Uint8Array(Math.ceil(bytes.length / 2));
	const scale: number[] = [];
	for (let row = 0; row < matrix.rows; row++) {
		const values = bytes.subarray(row * matrix.cols, (row + 1) * matrix.cols);
		const step = Math.max(...Array.from(values, Math.abs)) / 7 || 1;
		scale.push(scales[row] * step);
		values.forEach((value, col) => {
			const index = row * matrix.cols + col;
			packed[index >> 1] |= (Math.round(value / step) & 15) << ((index & 1) * 4);
		});
	}
	return { ...matrix, bits: 4, scale, data: toBase64(packed) };
};

const withMatrices = (model: NeuralModel, map: (matrix: QuantizedMatrix) => QuantizedMatrix): NeuralModel => ({
	...model,
	matrices: Object.fromEntries(Object.entries(model.matrices).map(([name, matrix]) => [name, map(matrix)])),
});

const score = (model: NeuralModel): Float32Array => {
	const root = fromHtml(page);
	const blocks = segmentBlocks(root);
	const features = blockFeatures({ root, blocks, collector: new MetricsCollector() });
	return scoreBlocksNeural(blocks, features, FEATURE_COUNT, model);
};

describe.runIf(NEURAL_MODEL)("neural model encodings", () => {
	const model = NEURAL_MODEL as NeuralModel;

	it("decodes packed scales exactly", () => {
		const unpacked = withMatrices(model, (matrix) => ({ ...matrix, scale: unpackScales(matrix.scale) }));
		const packed = withMatrices(unpacked, (matrix) => ({ ...matrix, scale: packScales(matrix.scale as number[]) }));
		expect(score(unpacked)).toEqual(score(model));
		expect(score(packed)).toEqual(score(unpacked));
	});

	it("decodes int4 values", () => {
		const reference = score(model);
		const int4 = score(withMatrices(model, toInt4));
		expect(int4).toHaveLength(reference.length);
		int4.forEach((probability, index) => expect(Math.abs(probability - reference[index])).toBeLessThan(0.2));
	});
});

const syntheticMatrix = (rows: number, cols: number, seed = 1): QuantizedMatrix => {
	const bytes = new Int8Array(rows * cols);
	const scale: number[] = [];
	for (let r = 0; r < rows; r++) {
		scale.push(0.01);
		for (let c = 0; c < cols; c++) {
			bytes[r * cols + c] = ((r * 7 + c * 13 + seed) % 19) - 9;
		}
	}
	return { rows, cols, scale, data: toBase64(new Uint8Array(bytes.buffer)) };
};

describe("block-gru-v4 runtime", () => {
	it("scores blocks deterministically with DOM tree pooling, exact vocab, packed scales and int4", () => {
		const h = 4;
		const emb = 4;
		const numOut = 6;
		const model: NeuralModelV4 = {
			kind: "block-gru-v4",
			features: FEATURE_COUNT,
			exactText: ["w:title", "w:story"],
			exactCls: ["t0:p", "k:article"],
			textHash: 8,
			clsHash: 8,
			emb,
			hidden: h,
			hasTree: true,
			mean: new Array(FEATURE_COUNT).fill(0),
			std: new Array(FEATURE_COUNT).fill(1),
			matrices: {
				"num.0.weight": syntheticMatrix(numOut, FEATURE_COUNT, 1),
				"text.weight": syntheticMatrix(10, emb, 2),
				"cls.weight": syntheticMatrix(10, emb, 3),
				"mix.0.weight": syntheticMatrix(h, numOut + 2 * emb, 4),
				"page_attn.weight": syntheticMatrix(1, h, 5),
				"fuse.0.weight": syntheticMatrix(h, 6 * h, 6),
				"rnn.weight_ih_l0": syntheticMatrix(3 * h, h, 7),
				"rnn.weight_hh_l0": syntheticMatrix(3 * h, h, 8),
				"rnn.weight_ih_l0_reverse": syntheticMatrix(3 * h, h, 9),
				"rnn.weight_hh_l0_reverse": syntheticMatrix(3 * h, h, 10),
				"out_main.weight": syntheticMatrix(1, 4 * h, 11),
			},
			vectors: {
				"num.0.bias": new Array(numOut).fill(0),
				"mix.0.bias": new Array(h).fill(0),
				"mix.1.weight": new Array(h).fill(1),
				"mix.1.bias": new Array(h).fill(0),
				"page_attn.bias": [0],
				"fuse.0.bias": new Array(h).fill(0),
				"fuse.1.weight": new Array(h).fill(1),
				"fuse.1.bias": new Array(h).fill(0),
				"rnn.bias_ih_l0": new Array(3 * h).fill(0),
				"rnn.bias_hh_l0": new Array(3 * h).fill(0),
				"rnn.bias_ih_l0_reverse": new Array(3 * h).fill(0),
				"rnn.bias_hh_l0_reverse": new Array(3 * h).fill(0),
				"out_main.bias": [0],
			},
		};

		const probs = score(model);
		expect(probs.length).toBeGreaterThan(2);
		for (const p of probs) {
			expect(p).toBeGreaterThan(0);
			expect(p).toBeLessThan(1);
		}
		const packed = withMatrices(model, (matrix) => ({ ...matrix, scale: packScales(matrix.scale as number[]) }));
		expect(score(packed)).toEqual(probs);

		const int4 = score(withMatrices(model, toInt4));
		expect(int4).toHaveLength(probs.length);
		int4.forEach((p, idx) => expect(Math.abs(p - probs[idx])).toBeLessThan(0.15));
	});
});
