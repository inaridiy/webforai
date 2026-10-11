import { fromHtml } from "hast-util-from-html";
import { describe, expect, it } from "vitest";

import { MetricsCollector } from "../../utils/hast-fast";
import { FEATURE_COUNT, blockFeatures } from "./block-features";
import { segmentBlocks } from "./blocks";
import { type NeuralModel, type QuantizedMatrix, scoreBlocksNeural } from "./neural-model";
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

/** Requantizes one int8 matrix to int4 per row (reference for `bits: 4`). */
const toInt4 = (matrix: QuantizedMatrix): QuantizedMatrix => {
	const bytes = new Int8Array(fromBase64(matrix.data).buffer);
	const scales = matrix.scale as number[];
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
		const packed = withMatrices(model, (matrix) => ({ ...matrix, scale: packScales(matrix.scale as number[]) }));
		expect(score(packed)).toEqual(score(model));
	});

	it("decodes int4 values", () => {
		const reference = score(model);
		const int4 = score(withMatrices(model, toInt4));
		expect(int4).toHaveLength(reference.length);
		int4.forEach((probability, index) => expect(Math.abs(probability - reference[index])).toBeLessThan(0.2));
	});
});
