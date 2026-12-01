import type { Element } from "hast";
import { type TextBlock, ancestorsOf } from "./blocks";
import { domTreeGroups } from "./v4-signals";

/**
 * A small sequence model over a page's blocks: each block's feature row, hashed words and
 * character bigrams of its text and hashed tag/class tokens of its nearest ancestors are encoded,
 * a two-layer bidirectional GRU reads the page in order, and a linear head gives the probability
 * that the block is main content. It sees what the GBDT cannot: the words themselves and the run
 * of the page around each block.
 *
 * Weights are stored as int8 rows with one scale each (see `neural-model.generated.ts`).
 */

export interface QuantizedMatrix {
	rows: number;
	cols: number;
	/**
	 * One scale per row: numbers, or base64 of 3 bytes per row, little-endian
	 * `p = m * 16 + k`, decoding exactly to the decimal `m / 10^k` (k < 16, m < 2^20).
	 */
	scale: number[] | string;
	/** Row-major values, base64: int8, or with `bits: 4` two int4 per byte (low nibble first). */
	data: string;
	/** Bits per value. Default 8. */
	bits?: 4 | 8;
}

export interface NeuralModelV1 {
	kind: "block-gru";
	buckets: number;
	emb: number;
	hidden: number;
	features: number;
	mean: number[];
	std: number[];
	matrices: Record<string, QuantizedMatrix>;
	vectors: Record<string, number[]>;
}

export interface NeuralModelV4 {
	kind: "block-gru-v4";
	exactText: string[];
	exactCls: string[];
	textHash: number;
	clsHash: number;
	emb: number;
	hidden: number;
	hasTree: boolean;
	features: number;
	mean: number[];
	std: number[];
	matrices: Record<string, QuantizedMatrix>;
	vectors: Record<string, number[]>;
}

export type NeuralModel = NeuralModelV1 | NeuralModelV4;

interface Dense {
	rows: number;
	cols: number;
	values: Float32Array;
}

const base64Bytes = (data: string): Uint8Array => Uint8Array.from(atob(data), (char) => char.charCodeAt(0));

const scalesOf = (matrix: QuantizedMatrix): number[] => {
	if (typeof matrix.scale !== "string") {
		return matrix.scale;
	}
	const bytes = base64Bytes(matrix.scale);
	return Array.from({ length: bytes.length / 3 }, (_, row) => {
		const packed = bytes[3 * row] | (bytes[3 * row + 1] << 8) | (bytes[3 * row + 2] << 16);
		return (packed >> 4) / 10 ** (packed & 15);
	});
};

const decode = (matrix: QuantizedMatrix): Dense => {
	const bytes = base64Bytes(matrix.data);
	const scales = scalesOf(matrix);
	const nibbles = matrix.bits === 4;
	const values = new Float32Array(matrix.rows * matrix.cols);
	for (let row = 0; row < matrix.rows; row++) {
		const scale = scales[row];
		for (let col = 0; col < matrix.cols; col++) {
			const index = row * matrix.cols + col;
			let value: number;
			if (nibbles) {
				const nibble = (bytes[index >> 1] >> ((index & 1) * 4)) & 15;
				value = nibble > 7 ? nibble - 16 : nibble;
			} else {
				const byte = bytes[index];
				value = byte > 127 ? byte - 256 : byte;
			}
			values[index] = value * scale;
		}
	}
	return { rows: matrix.rows, cols: matrix.cols, values };
};

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

/** CRC-32 state after `text`'s UTF-8 bytes, starting from `crc` (code points, no allocation). */
const crcUpdate = (crc: number, text: string): number => {
	let state = crc;
	const push = (byte: number) => {
		state = CRC_TABLE[(state ^ byte) & 0xff] ^ (state >>> 8);
	};
	for (let index = 0; index < text.length; index++) {
		let code = text.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
			const low = text.charCodeAt(index + 1);
			if (low >= 0xdc00 && low <= 0xdfff) {
				code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
				index += 1;
			}
		}
		if (code < 0x80) {
			push(code);
		} else if (code < 0x800) {
			push(0xc0 | (code >> 6));
			push(0x80 | (code & 0x3f));
		} else if (code < 0x10000) {
			push(0xe0 | (code >> 12));
			push(0x80 | ((code >> 6) & 0x3f));
			push(0x80 | (code & 0x3f));
		} else {
			push(0xf0 | (code >> 18));
			push(0x80 | ((code >> 12) & 0x3f));
			push(0x80 | ((code >> 6) & 0x3f));
			push(0x80 | (code & 0x3f));
		}
	}
	return state;
};

/** zlib's CRC-32 of `prefix + text` in UTF-8, as the trainer hashes tokens; the prefix state is reusable. */
const crcStart = (prefix: string): number => crcUpdate(0xffffffff, prefix);
const crcFinish = (state: number, text: string): number => (crcUpdate(state, text) ^ 0xffffffff) >>> 0;

const WORD_PREFIX = crcStart("w:");
const BIGRAM_PREFIX = crcStart("c:");
const CLASS_PREFIX = crcStart("k:");
const DEPTH_PREFIXES = [0, 1, 2, 3, 4].map((depth) => ({ tag: crcStart(`t${depth}:`), cls: crcStart(`k${depth}:`) }));

const WORD = /[\p{L}\p{N}]+/gu;
const MAX_WORDS = 40;
const MAX_BIGRAMS = 120;

/** Hashed words and character bigrams of a block's text (the first 300 characters). */
export const textTokens = (text: string, buckets: number): number[] => {
	const lower = text.slice(0, 300).toLowerCase();
	const out: number[] = [];
	for (const word of (lower.match(WORD) ?? []).slice(0, MAX_WORDS)) {
		out.push(crcFinish(WORD_PREFIX, word) % buckets);
	}
	const compact = Array.from(lower.replace(/ /g, ""));
	for (let index = 0; index < Math.min(compact.length - 1, MAX_BIGRAMS); index++) {
		out.push(crcFinish(BIGRAM_PREFIX, compact[index] + compact[index + 1]) % buckets);
	}
	return out.length > 0 ? out : [0];
};

const describe = (element: Element): string[] => {
	const className = element.properties?.className;
	const classes = Array.isArray(className) ? className.map(String) : [];
	const id = typeof element.properties?.id === "string" ? [`#${element.properties.id}`] : [];
	return [element.tagName, ...classes, ...id];
};

/** Hashed tokens of one element at one depth of the window (cached: siblings share ancestors). */
const elementTokens = (element: Element, depth: number, buckets: number, cache: Map<Element, number[][]>): number[] => {
	let byDepth = cache.get(element);
	if (!byDepth) {
		byDepth = [];
		cache.set(element, byDepth);
	}
	const cached = byDepth[depth];
	if (cached) {
		return cached;
	}
	const out: number[] = [];
	const parts = describe(element).join(" ").split(/\s+/).filter(Boolean);
	if (parts.length > 0) {
		const prefixes = DEPTH_PREFIXES[depth];
		out.push(crcFinish(prefixes.tag, parts[0]) % buckets);
		for (const token of parts.slice(1, 6)) {
			for (const piece of token.replace(/_/g, "-").toLowerCase().split("-").slice(0, 4)) {
				if (piece) {
					out.push(crcFinish(CLASS_PREFIX, piece) % buckets);
					out.push(crcFinish(prefixes.cls, piece) % buckets);
				}
			}
		}
	}
	byDepth[depth] = out;
	return out;
};

/** Hashed, depth-tagged tag and class tokens of the block's owner and its 4 nearest block ancestors. */
export const classTokens = (block: TextBlock, buckets: number, cache = new Map<Element, number[][]>()): number[] => {
	const out: number[] = [];
	ancestorsOf(block)
		.slice(-5)
		.forEach((element, depth) => {
			out.push(...elementTokens(element as Element, depth, buckets, cache));
		});
	return out.length > 0 ? out : [0];
};

const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value));

const INV_SQRT2 = Math.SQRT1_2;

/** Abramowitz & Stegun 7.1.26 erf approximation (max error < 1.5e-7), matching PyTorch `nn.GELU()`. */
const gelu = (x: number): number => {
	const z = x * INV_SQRT2;
	const sign = z < 0 ? -1 : 1;
	const a = Math.abs(z);
	const t = 1 / (1 + 0.3275911 * a);
	const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
	const erf = sign * (1 - poly * Math.exp(-a * a));
	return 0.5 * x * (1 + erf);
};

const layerNormInPlace = (vec: Float32Array, weight: number[], bias: number[]): void => {
	const n = vec.length;
	let mean = 0;
	for (let i = 0; i < n; i++) {
		mean += vec[i];
	}
	mean /= n;
	let variance = 0;
	for (let i = 0; i < n; i++) {
		const diff = vec[i] - mean;
		variance += diff * diff;
	}
	const inv = 1 / Math.sqrt(variance / n + 1e-5);
	for (let i = 0; i < n; i++) {
		vec[i] = (vec[i] - mean) * inv * weight[i] + bias[i];
	}
};

const groupMeanPool = (src: Float32Array, count: number, width: number, groupIds: Int32Array): Float32Array => {
	const out = new Float32Array(src);
	let maxG = -1;
	for (let i = 0; i < count; i++) {
		if (groupIds[i] > maxG) {
			maxG = groupIds[i];
		}
	}
	if (maxG < 0) {
		return out;
	}
	const numG = maxG + 1;
	const sums = new Float32Array(numG * width);
	const counts = new Float32Array(numG);
	for (let i = 0; i < count; i++) {
		const g = groupIds[i];
		if (g < 0) {
			continue;
		}
		counts[g] += 1;
		const sb = i * width;
		const gb = g * width;
		for (let k = 0; k < width; k++) {
			sums[gb + k] += src[sb + k];
		}
	}
	for (let g = 0; g < numG; g++) {
		const c = counts[g];
		if (c > 0) {
			const gb = g * width;
			for (let k = 0; k < width; k++) {
				sums[gb + k] /= c;
			}
		}
	}
	for (let i = 0; i < count; i++) {
		const g = groupIds[i];
		if (g >= 0) {
			out.set(sums.subarray(g * width, (g + 1) * width), i * width);
		}
	}
	return out;
};

const textTokensV4 = (text: string, exact: Map<string, number>, hashBuckets: number): number[] => {
	const lower = text.slice(0, 300).toLowerCase();
	const offset = exact.size;
	const out: number[] = [];
	for (const word of (lower.match(WORD) ?? []).slice(0, MAX_WORDS)) {
		const id = exact.get(`w:${word}`);
		out.push(id !== undefined ? id : offset + (crcFinish(WORD_PREFIX, word) % hashBuckets));
	}
	const compact = Array.from(lower.replace(/ /g, ""));
	for (let index = 0; index < Math.min(compact.length - 1, MAX_BIGRAMS); index++) {
		const bi = compact[index] + compact[index + 1];
		const id = exact.get(`c:${bi}`);
		out.push(id !== undefined ? id : offset + (crcFinish(BIGRAM_PREFIX, bi) % hashBuckets));
	}
	return out.length > 0 ? out : [0];
};

const pushPieceTokensV4 = (
	token: string,
	depth: number,
	exact: Map<string, number>,
	offset: number,
	hashBuckets: number,
	out: number[],
): void => {
	const clsPrefix = DEPTH_PREFIXES[depth].cls;
	for (const piece of token.replace(/_/g, "-").toLowerCase().split("-").slice(0, 4)) {
		if (!piece) {
			continue;
		}
		const kId = exact.get(`k:${piece}`);
		out.push(kId !== undefined ? kId : offset + (crcFinish(CLASS_PREFIX, piece) % hashBuckets));
		const kdId = exact.get(`k${depth}:${piece}`);
		out.push(kdId !== undefined ? kdId : offset + (crcFinish(clsPrefix, piece) % hashBuckets));
	}
};

const elementTokensV4 = (
	element: Element,
	depth: number,
	exact: Map<string, number>,
	hashBuckets: number,
	cache: Map<Element, number[][]>,
): number[] => {
	let byDepth = cache.get(element);
	if (!byDepth) {
		byDepth = [];
		cache.set(element, byDepth);
	}
	const cached = byDepth[depth];
	if (cached) {
		return cached;
	}
	const offset = exact.size;
	const out: number[] = [];
	const parts = describe(element).join(" ").split(/\s+/).filter(Boolean);
	if (parts.length > 0) {
		const tagId = exact.get(`t${depth}:${parts[0]}`);
		out.push(tagId !== undefined ? tagId : offset + (crcFinish(DEPTH_PREFIXES[depth].tag, parts[0]) % hashBuckets));
		for (const token of parts.slice(1, 6)) {
			pushPieceTokensV4(token, depth, exact, offset, hashBuckets, out);
		}
	}
	byDepth[depth] = out;
	return out;
};

const classTokensV4 = (
	block: TextBlock,
	exact: Map<string, number>,
	hashBuckets: number,
	cache: Map<Element, number[][]>,
): number[] => {
	const out: number[] = [];
	ancestorsOf(block)
		.slice(-5)
		.forEach((element, depth) => {
			out.push(...elementTokensV4(element as Element, depth, exact, hashBuckets, cache));
		});
	return out.length > 0 ? out : [0];
};

/** out += W · input (+ bias), W rows × cols. */
const affine = (
	w: Dense,
	bias: number[] | undefined,
	input: Float32Array,
	inputOffset: number,
	out: Float32Array,
): void => {
	const { rows, cols, values } = w;
	for (let row = 0, base = 0; row < rows; row++, base += cols) {
		let sum = bias === undefined ? 0 : bias[row];
		for (let col = 0; col < cols; col++) {
			sum += values[base + col] * input[inputOffset + col];
		}
		out[row] = sum;
	}
};

interface Layer {
	ih: Dense;
	hh: Dense;
	bih: number[];
	bhh: number[];
}

/** One direction of a GRU layer over `count` rows of `input` (width `width`), writing `hidden` columns at `outOffset`. */
const runGru = (
	layer: Layer,
	input: Float32Array,
	width: number,
	count: number,
	hidden: number,
	reverse: boolean,
	output: Float32Array,
	outWidth: number,
	outOffset: number,
): void => {
	const h = new Float32Array(hidden);
	const gi = new Float32Array(3 * hidden);
	const gh = new Float32Array(3 * hidden);
	for (let step = 0; step < count; step++) {
		const t = reverse ? count - 1 - step : step;
		affine(layer.ih, layer.bih, input, t * width, gi);
		affine(layer.hh, layer.bhh, h, 0, gh);
		for (let k = 0; k < hidden; k++) {
			const r = sigmoid(gi[k] + gh[k]);
			const z = sigmoid(gi[hidden + k] + gh[hidden + k]);
			const n = Math.tanh(gi[2 * hidden + k] + r * gh[2 * hidden + k]);
			h[k] = (1 - z) * n + z * h[k];
			output[t * outWidth + outOffset + k] = h[k];
		}
	}
};

interface PreparedV1 {
	kind: "block-gru";
	model: NeuralModelV1;
	num: Dense;
	text: Dense;
	cls: Dense;
	mix: Dense;
	out: Dense;
	layers: Layer[][];
}

interface PreparedV4 {
	kind: "block-gru-v4";
	model: NeuralModelV4;
	exactText: Map<string, number>;
	exactCls: Map<string, number>;
	num: Dense;
	text: Dense;
	cls: Dense;
	mix: Dense;
	pageAttn: Dense;
	fuse: Dense;
	outMain: Dense;
	outComment?: Dense;
	layers: Layer[][];
}

type Prepared = PreparedV1 | PreparedV4;

const prepared = new WeakMap<NeuralModel, Prepared>();

const decodeLayers = (model: NeuralModel): Layer[][] => {
	const m = (name: string) => decode(model.matrices[name]);
	const layer = (suffix: string): Layer => ({
		ih: m(`rnn.weight_ih_${suffix}`),
		hh: m(`rnn.weight_hh_${suffix}`),
		bih: model.vectors[`rnn.bias_ih_${suffix}`],
		bhh: model.vectors[`rnn.bias_hh_${suffix}`],
	});
	return [0, 1, 2, 3]
		.filter((index) => model.matrices[`rnn.weight_ih_l${index}`] !== undefined)
		.map((index) => [layer(`l${index}`), layer(`l${index}_reverse`)]);
};

const prepare = (model: NeuralModel): Prepared => {
	const cached = prepared.get(model);
	if (cached) {
		return cached;
	}
	const m = (name: string) => decode(model.matrices[name]);
	if (model.kind === "block-gru-v4") {
		const exactText = new Map<string, number>();
		model.exactText.forEach((tok, idx) => exactText.set(tok, idx));
		const exactCls = new Map<string, number>();
		model.exactCls.forEach((tok, idx) => exactCls.set(tok, idx));
		const result: PreparedV4 = {
			kind: "block-gru-v4",
			model,
			exactText,
			exactCls,
			num: m("num.0.weight"),
			text: m("text.weight"),
			cls: m("cls.weight"),
			mix: m("mix.0.weight"),
			pageAttn: m("page_attn.weight"),
			fuse: m("fuse.0.weight"),
			outMain: m("out_main.weight"),
			outComment: model.matrices["out_comment.weight"] ? m("out_comment.weight") : undefined,
			layers: decodeLayers(model),
		};
		prepared.set(model, result);
		return result;
	}
	const result: PreparedV1 = {
		kind: "block-gru",
		model,
		num: m("num.0.weight"),
		text: m("text.weight"),
		cls: m("cls.weight"),
		mix: m("mix.0.weight"),
		out: m("out.weight"),
		layers: decodeLayers(model),
	};
	prepared.set(model, result);
	return result;
};

/** True when the model's shapes match the feature rows it will be given. */
export const isUsableNeuralModel = (model: NeuralModel | undefined, featureCount: number): model is NeuralModel =>
	model !== undefined &&
	(model.kind === "block-gru" || model.kind === "block-gru-v4") &&
	model.features === featureCount &&
	model.mean.length === featureCount;

const addBag = (table: Dense, tokens: number[], out: Float32Array, offset: number): void => {
	const width = table.cols;
	const inverse = 1 / tokens.length;
	for (const token of tokens) {
		const base = token * width;
		for (let k = 0; k < width; k++) {
			out[offset + k] += table.values[base + k] * inverse;
		}
	}
};

const computeGlobalContext = (
	blockVectors: Float32Array,
	count: number,
	hidden: number,
	pageAttn: Dense,
	pageAttnBias: number[],
): Float32Array => {
	const scores = new Float32Array(count);
	let maxScore = Number.NEGATIVE_INFINITY;
	const single = new Float32Array(1);
	for (let i = 0; i < count; i++) {
		affine(pageAttn, pageAttnBias, blockVectors, i * hidden, single);
		scores[i] = single[0];
		if (single[0] > maxScore) {
			maxScore = single[0];
		}
	}
	let sumExp = 0;
	for (let i = 0; i < count; i++) {
		scores[i] = Math.exp(scores[i] - maxScore);
		sumExp += scores[i];
	}
	const globalVec = new Float32Array(hidden);
	const invSum = sumExp > 0 ? 1 / sumExp : 0;
	for (let i = 0; i < count; i++) {
		const w = scores[i] * invSum;
		const base = i * hidden;
		for (let k = 0; k < hidden; k++) {
			globalVec[k] += blockVectors[base + k] * w;
		}
	}
	return globalVec;
};

const encodeBlocksV4 = (
	blocks: TextBlock[],
	features: Float32Array,
	featureCount: number,
	p: PreparedV4,
): Float32Array => {
	const { model } = p;
	const hidden = model.hidden;
	const emb = model.emb;
	const numWidth = p.num.rows;
	const blockVectors = new Float32Array(blocks.length * hidden);
	const row = new Float32Array(featureCount);
	const numOut = new Float32Array(numWidth);
	const mixInput = new Float32Array(numWidth + 2 * emb);
	const mixOut = new Float32Array(hidden);
	const numBias = model.vectors["num.0.bias"];
	const mixBias = model.vectors["mix.0.bias"];
	const mixLnW = model.vectors["mix.1.weight"];
	const mixLnB = model.vectors["mix.1.bias"];
	const classCache = new Map<Element, number[][]>();

	for (const block of blocks) {
		const index = block.index;
		for (let k = 0; k < featureCount; k++) {
			row[k] = (features[index * featureCount + k] - model.mean[k]) / model.std[k];
		}
		affine(p.num, numBias, row, 0, numOut);
		mixInput.fill(0);
		for (let k = 0; k < numWidth; k++) {
			mixInput[k] = gelu(numOut[k]);
		}
		addBag(p.text, textTokensV4(block.text, p.exactText, model.textHash), mixInput, numWidth);
		addBag(p.cls, classTokensV4(block, p.exactCls, model.clsHash, classCache), mixInput, numWidth + emb);
		affine(p.mix, mixBias, mixInput, 0, mixOut);
		layerNormInPlace(mixOut, mixLnW, mixLnB);
		for (let k = 0; k < hidden; k++) {
			blockVectors[index * hidden + k] = gelu(mixOut[k]);
		}
	}
	return blockVectors;
};

const fuseContextV4 = (blocks: TextBlock[], blockVectors: Float32Array, p: PreparedV4): Float32Array => {
	const { model } = p;
	const count = blocks.length;
	const hidden = model.hidden;
	const globalVec = computeGlobalContext(blockVectors, count, hidden, p.pageAttn, model.vectors["page_attn.bias"]);
	const groups = model.hasTree ? domTreeGroups(blocks) : undefined;
	const sibPool = groups ? groupMeanPool(blockVectors, count, hidden, groups.sib) : blockVectors;
	const p1Pool = groups ? groupMeanPool(blockVectors, count, hidden, groups.par) : undefined;
	const p2Pool = groups ? groupMeanPool(blockVectors, count, hidden, groups.gpar) : undefined;

	const fuseInput = new Float32Array(p.fuse.cols);
	const fuseOut = new Float32Array(hidden);
	const fusedVectors = new Float32Array(count * hidden);
	const fuseBias = model.vectors["fuse.0.bias"];
	const fuseLnW = model.vectors["fuse.1.weight"];
	const fuseLnB = model.vectors["fuse.1.bias"];

	for (let i = 0; i < count; i++) {
		const base = i * hidden;
		let off = 0;
		fuseInput.set(blockVectors.subarray(base, base + hidden), off);
		off += hidden;
		if (p1Pool && p2Pool) {
			fuseInput.set(p1Pool.subarray(base, base + hidden), off);
			off += hidden;
			fuseInput.set(p2Pool.subarray(base, base + hidden), off);
			off += hidden;
		}
		fuseInput.set(sibPool.subarray(base, base + hidden), off);
		off += hidden;
		for (let k = 0; k < hidden; k++) {
			fuseInput[off + k] = blockVectors[base + k] - globalVec[k];
			fuseInput[off + hidden + k] = blockVectors[base + k] * globalVec[k];
		}
		affine(p.fuse, fuseBias, fuseInput, 0, fuseOut);
		layerNormInPlace(fuseOut, fuseLnW, fuseLnB);
		for (let k = 0; k < hidden; k++) {
			fusedVectors[base + k] = gelu(fuseOut[k]);
		}
	}
	return fusedVectors;
};

const scoreBlocksNeuralV4 = (
	blocks: TextBlock[],
	features: Float32Array,
	featureCount: number,
	p: PreparedV4,
): Float32Array => {
	const { model } = p;
	const count = blocks.length;
	const hidden = model.hidden;
	const blockVectors = encodeBlocksV4(blocks, features, featureCount, p);
	const fusedVectors = fuseContextV4(blocks, blockVectors, p);

	let input = fusedVectors;
	let width = hidden;
	for (const [forward, backward] of p.layers) {
		const output = new Float32Array(count * 2 * hidden);
		runGru(forward, input, width, count, hidden, false, output, 2 * hidden, 0);
		runGru(backward, input, width, count, hidden, true, output, 2 * hidden, hidden);
		input = output;
		width = 2 * hidden;
	}

	const out = new Float32Array(count);
	const outBias = model.vectors["out_main.bias"][0];
	const wOut = p.outMain.values;
	for (let i = 0; i < count; i++) {
		let sum = outBias;
		const cBase = i * 2 * hidden;
		const hBase = i * hidden;
		for (let k = 0; k < 2 * hidden; k++) {
			sum += wOut[k] * input[cBase + k];
		}
		for (let k = 0; k < hidden; k++) {
			sum += wOut[2 * hidden + k] * fusedVectors[hBase + k];
			sum += wOut[3 * hidden + k] * blockVectors[hBase + k];
		}
		out[i] = sigmoid(sum);
	}
	return out;
};

/** Probability of main content for every block, from its feature row and the page around it. */
export const scoreBlocksNeural = (
	blocks: TextBlock[],
	features: Float32Array,
	featureCount: number,
	model: NeuralModel,
): Float32Array => {
	const p = prepare(model);
	if (p.kind === "block-gru-v4") {
		return scoreBlocksNeuralV4(blocks, features, featureCount, p);
	}
	const count = blocks.length;
	const hidden = p.model.hidden;
	const emb = p.model.emb;
	const numWidth = p.num.rows;
	const mixIn = numWidth + 2 * emb;
	const blockVectors = new Float32Array(count * hidden);
	const row = new Float32Array(featureCount);
	const numOut = new Float32Array(numWidth);
	const mixInput = new Float32Array(mixIn);
	const mixOut = new Float32Array(hidden);
	const numBias = p.model.vectors["num.0.bias"];
	const mixBias = p.model.vectors["mix.0.bias"];
	const classCache = new Map<Element, number[][]>();
	for (const block of blocks) {
		const index = block.index;
		for (let k = 0; k < featureCount; k++) {
			row[k] = (features[index * featureCount + k] - p.model.mean[k]) / p.model.std[k];
		}
		affine(p.num, numBias, row, 0, numOut);
		mixInput.fill(0);
		for (let k = 0; k < numWidth; k++) {
			mixInput[k] = Math.max(0, numOut[k]);
		}
		addBag(p.text, textTokens(block.text, p.model.buckets), mixInput, numWidth);
		addBag(p.cls, classTokens(block, p.model.buckets, classCache), mixInput, numWidth + emb);
		affine(p.mix, mixBias, mixInput, 0, mixOut);
		for (let k = 0; k < hidden; k++) {
			blockVectors[index * hidden + k] = Math.max(0, mixOut[k]);
		}
	}

	let input = blockVectors;
	let width = hidden;
	for (const [forward, backward] of p.layers) {
		const output = new Float32Array(count * 2 * hidden);
		runGru(forward, input, width, count, hidden, false, output, 2 * hidden, 0);
		runGru(backward, input, width, count, hidden, true, output, 2 * hidden, hidden);
		input = output;
		width = 2 * hidden;
	}

	const out = new Float32Array(count);
	const outBias = p.model.vectors["out.bias"][0];
	for (let index = 0; index < count; index++) {
		let sum = outBias;
		for (let k = 0; k < 2 * hidden; k++) {
			sum += p.out.values[k] * input[index * 2 * hidden + k];
		}
		for (let k = 0; k < hidden; k++) {
			sum += p.out.values[2 * hidden + k] * blockVectors[index * hidden + k];
		}
		out[index] = sigmoid(sum);
	}
	return out;
};
