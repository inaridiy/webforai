/*
  Builds the published `dist/` with no runtime dependencies:

  - `dist/*.js`: ESM, one bundle per public entry point with shared chunks in `dist/chunks/`;
  - `dist/cjs/*.js`: CommonJS, one self-contained bundle per entry point;
  - `dist/types/*.d.ts`: declarations bundled per entry point (shared chunks in
    `dist/types/chunks/`), with the hast, mdast and mdast-util-to-markdown types they use inlined.

  Everything the library imports is bundled except the optional browser-driver peers, which only
  their own `webforai/loaders/*` entry imports. The build then checks what the integrators rely on
  (see docs/specs/packages.md) and fails when a check does not hold.

  The first version was inspired by @honojs/hono's and @kaze-style/react's build scripts.
  MIT License
  Copyright (c) 2024 - present, inaridiy and webforai contributors
*/

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import arg from "arg";
import { type BuildOptions, type Metafile, build, context } from "esbuild";
import { rollup } from "rollup";
import { dts } from "rollup-plugin-dts";

const args = arg({ "--watch": Boolean, "--notices": Boolean });
const isWatch = Boolean(args["--watch"]);
/** Rewrites the bundled-package section of THIRD_PARTY_NOTICES.md instead of checking it. */
const writeNotices = Boolean(args["--notices"]);

/** Public entry points, by output path (without extension) under `dist/`. */
const ENTRIES: Record<string, string> = {
	index: "./src/index.ts",
	lite: "./src/lite.ts",
	"platform/index": "./src/platform/index.ts",
	"loaders/fetch": "./src/loaders/fetch.ts",
	"loaders/geometry": "./src/loaders/geometry.ts",
	"loaders/playwright": "./src/loaders/playwright.ts",
	"loaders/puppeteer": "./src/loaders/puppeteer.ts",
	"loaders/cf-puppeteer": "./src/loaders/cf-puppeteer.ts",
};

/** Optional peer dependencies: imported only by their own loader, never bundled. */
const PEERS = ["@cloudflare/puppeteer", "playwright-core", "puppeteer"];

/** Entry points that must run anywhere: browsers and Workers without `nodejs_compat`. */
const PORTABLE = ["index", "lite", "platform/index", "loaders/fetch", "loaders/geometry"];

/** Declarations for `import` (ESM) and for `require` (CommonJS, next to the CommonJS bundles). */
const TYPES_DIRS = ["./dist/types", "./dist/cjs/types"];

/** Model weights `webforai/lite` must not reach (the sequence model and the role models). */
const LITE_FORBIDDEN = /neural-model\.generated|role-model\.generated|block-gru/;

const common: BuildOptions = {
	entryPoints: ENTRIES,
	bundle: true,
	// `neutral` takes no `browser` or `node` export condition: decode-named-character-reference's
	// `browser` build decodes entities with `document`, which Workers do not have.
	platform: "neutral",
	mainFields: ["module", "main"],
	target: "es2020",
	external: PEERS,
	logLevel: "info",
	metafile: true,
};

/**
 * ESM-only entry points that are not public: each makes esbuild split its module graph into a chunk
 * of its own, which `"sideEffects": false` lets a consumer's bundler drop when unused.
 * `defineSelectorAdapter` is the only user of hast-util-select (about 40 KB minified).
 */
const SPLIT_ENTRIES: Record<string, string> = {
	"chunks/define-selector-adapter": "./src/adapters/define-selector-adapter.ts",
};

const esmOptions: BuildOptions = {
	...common,
	entryPoints: { ...ENTRIES, ...SPLIT_ENTRIES },
	outdir: "./dist",
	format: "esm",
	splitting: true,
	chunkNames: "chunks/[name]-[hash]",
};

const cjsOptions: BuildOptions = {
	...common,
	outdir: "./dist/cjs",
	format: "cjs",
};

const fail = (message: string): never => {
	throw new Error(`build check failed: ${message}`);
};

/** Output files reachable from `entry` (static and dynamic imports), the entry included. */
const reachableOutputs = (metafile: Metafile, entry: string): string[] => {
	const seen = new Set<string>();
	const queue = [entry];
	while (queue.length > 0) {
		const file = queue.pop() as string;
		if (seen.has(file)) {
			continue;
		}
		seen.add(file);
		for (const imported of metafile.outputs[file]?.imports ?? []) {
			if (!imported.external) {
				queue.push(imported.path);
			}
		}
	}
	return [...seen];
};

/** The checks integrators rely on; each failure stops the build. */
const checkOutputs = (metafile: Metafile, outdir: string, format: "esm" | "cjs"): void => {
	const entryFile = (name: string) => path.posix.join(outdir.replace(/^\.\//, ""), `${name}.js`);
	for (const name of Object.keys(ENTRIES)) {
		if (!metafile.outputs[entryFile(name)]) {
			fail(`${format}: no output for entry point ${name}`);
		}
	}

	for (const name of PORTABLE) {
		for (const file of reachableOutputs(metafile, entryFile(name))) {
			const output = metafile.outputs[file];
			const externals = (output?.imports ?? []).filter((imported) => imported.external).map((i) => i.path);
			if (externals.length > 0) {
				fail(`${format}: ${name} reaches ${file}, which imports ${externals.join(", ")}`);
			}
			const text = fs.readFileSync(file, "utf8");
			if (/\bfrom\s*["']node:|\brequire\(\s*["']node:|\bimport\(\s*["']node:/.test(text)) {
				fail(`${format}: ${name} reaches ${file}, which imports a Node.js built-in`);
			}
		}
	}

	const inputsOf = (name: string): string[] =>
		reachableOutputs(metafile, entryFile(name)).flatMap((file) => Object.keys(metafile.outputs[file]?.inputs ?? {}));
	const liteInputs = inputsOf("lite");
	const forbidden = liteInputs.filter((input) => LITE_FORBIDDEN.test(input));
	if (forbidden.length > 0) {
		fail(`${format}: webforai/lite reaches ${forbidden.join(", ")}`);
	}
	// Not vacuous: the full entry point does carry the weights lite leaves out.
	if (!inputsOf("index").some((input) => LITE_FORBIDDEN.test(input))) {
		fail(`${format}: the lite check matched nothing in the full entry point`);
	}
	// The public selector helpers keep hast-util-select; the conversion path must not need it.
	if (liteInputs.some((input) => input.includes("hast-util-select") || input.includes("css-selector-parser"))) {
		fail(`${format}: webforai/lite reaches hast-util-select`);
	}
};

/**
 * Bundles the declarations of every entry point, inlining the AST and Markdown types they use.
 * Returns the files they were built from, so that the packages inlined get their notices too.
 */
const buildTypes = async (): Promise<string[]> => {
	const staging = "./dist/.types-staging";
	execFileSync("tsc", ["--project", "tsconfig.build.json", "--emitDeclarationOnly", "--outDir", staging], {
		stdio: "inherit",
		shell: process.platform === "win32",
	});
	const input = Object.fromEntries(
		Object.keys(ENTRIES).map((name) => [name, path.join(staging, `${name}.d.ts`)] as const),
	);
	const bundle = await rollup({
		input,
		external: PEERS,
		plugins: [dts({ respectExternal: true, compilerOptions: { preserveSymlinks: false } })],
		onwarn: (warning, warn) => {
			// Circular type references are harmless in declarations.
			if (warning.code !== "CIRCULAR_DEPENDENCY") {
				warn(warning);
			}
		},
	});
	// The same declarations twice: `dist/types` is ESM (the package's `"type": "module"`), and
	// `dist/cjs/types` is CommonJS (under `dist/cjs/package.json`), so that TypeScript's `node16`
	// resolution sees declarations of the format each `exports` condition loads.
	const sources = new Set<string>();
	for (const dir of TYPES_DIRS) {
		const { output } = await bundle.write({
			dir,
			format: "es",
			entryFileNames: "[name].d.ts",
			chunkFileNames: (chunk) => `chunks/${chunk.name.replace(/\.d$/, "")}-[hash].d.ts`,
		});
		for (const chunk of output) {
			if (chunk.type === "chunk") {
				for (const id of chunk.moduleIds) {
					sources.add(path.relative(process.cwd(), id));
				}
			}
		}
		checkTypes(dir);
	}
	await bundle.close();
	fs.rmSync(staging, { recursive: true, force: true });
	return [...sources];
};

/** Declarations may import only each other and the optional peers. */
const checkTypes = (dir: string): void => {
	for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
		if (!(entry.isFile() && entry.name.endsWith(".d.ts"))) {
			continue;
		}
		const file = path.join(entry.parentPath ?? entry.path, entry.name);
		const text = fs.readFileSync(file, "utf8");
		// Import and export statements, and `import("…")` types; JSDoc examples are not code.
		const specifiers = [
			...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm),
			...text.matchAll(/^\s*import\s*["']([^"']+)["']/gm),
			...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
		].map((match) => match[1] as string);
		for (const specifier of specifiers) {
			if (!(specifier.startsWith(".") || PEERS.includes(specifier))) {
				fail(`${file} imports "${specifier}"`);
			}
		}
		if (/^\s*\/\/\/\s*<reference\s+types=/m.test(text) || /^\s*declare\s+module\s+["']/m.test(text)) {
			fail(`${file} references or augments an external module`);
		}
	}
};

/** Licenses a bundled package may carry: permissive ones only. */
const ALLOWED_LICENSES = new Set(["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD"]);

/** THIRD_PARTY_NOTICES.md is hand-written above this line and generated below it. */
const NOTICES_MARKER =
	"<!-- Bundled packages: generated by `pnpm --filter webforai build:notices`. Do not edit below. -->";

/** The directory of the npm package an input path belongs to, if it comes from `node_modules`. */
const packageDirOf = (input: string): string | undefined => {
	const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\/(?!.*node_modules\/)/.exec(input);
	return match?.[1];
};

const MIT_TEXT = `MIT License

Copyright (c) <holder>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const ISC_TEXT = `ISC License

Copyright (c) <holder>

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`;

/** Standard texts for packages that declare a license but ship no license file. */
const LICENSE_TEXTS: Record<string, string> = { MIT: MIT_TEXT, ISC: ISC_TEXT };

interface BundledPackage {
	name: string;
	version: string;
	license: string;
	homepage: string;
	text: string;
}

const readBundledPackage = (dir: string): BundledPackage => {
	const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
	const license = typeof manifest.license === "string" ? manifest.license : manifest.license?.type;
	if (!ALLOWED_LICENSES.has(license)) {
		fail(`bundled ${manifest.name} is licensed ${license}, not on the permissive list`);
	}
	const licenseFile = fs.readdirSync(dir).find((file) => /^licen[cs]e(\.(md|txt))?$/i.test(file));
	const author = typeof manifest.author === "string" ? manifest.author : manifest.author?.name;
	if (!(licenseFile || (LICENSE_TEXTS[license] && author))) {
		return fail(`bundled ${manifest.name} ships no license file`);
	}
	const repository = typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url;
	const homepage = (repository ?? manifest.homepage ?? `https://www.npmjs.com/package/${manifest.name}`)
		.replace(/^git\+/, "")
		.replace(/\.git$/, "")
		.replace(/^git:\/\//, "https://")
		.replace(/^github:/, "https://github.com/")
		.replace(/^(?!https?:)([\w-]+\/[\w.-]+)$/, "https://github.com/$1");
	return {
		name: manifest.name,
		version: manifest.version,
		license,
		homepage,
		// A package that ships no license file (boolbase, rehype-minify-whitespace) gets the text of
		// its declared license with the copyright of its declared author.
		text: licenseFile
			? fs.readFileSync(path.join(dir, licenseFile), "utf8").trim()
			: `(The npm package ships no license file; its package.json declares ${license}.)\n\n${(
					LICENSE_TEXTS[license] as string
				).replace("<holder>", author)}`,
	};
};

/**
 * Every bundled package — code in the bundles, or type declarations inlined into `dist/types` —
 * must carry a permissive license and have its notice in THIRD_PARTY_NOTICES.md.
 */
const checkNotices = (inputs: string[]): void => {
	const dirs = new Set(inputs.map(packageDirOf).filter(Boolean) as string[]);
	const packages = [...dirs]
		.map(readBundledPackage)
		.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
	const sections = packages.map(
		(pkg) => `### ${pkg.name}@${pkg.version}\n\n${pkg.license} — <${pkg.homepage}>\n\n\`\`\`\n${pkg.text}\n\`\`\`\n`,
	);
	const generated = `${NOTICES_MARKER}\n\n## Bundled packages\n\n\`dist/\` bundles the code of the following packages, or for \`@types/*\` their type declarations
(${packages.length} packages), so that \`webforai\` installs no dependencies. Their licenses follow.\n\n${sections.join(
		"\n",
	)}`;

	const notices = fs.readFileSync("./THIRD_PARTY_NOTICES.md", "utf8");
	const markerAt = notices.indexOf(NOTICES_MARKER);
	const written = markerAt < 0 ? `${notices.trimEnd()}\n\n` : notices.slice(0, markerAt);
	const expected = `${written}${generated}`;
	if (writeNotices) {
		fs.writeFileSync("./THIRD_PARTY_NOTICES.md", expected);
	} else if (notices !== expected) {
		fail("THIRD_PARTY_NOTICES.md is out of date with the bundled packages; run `pnpm --filter webforai build:notices`");
	}
	console.log(`bundled packages (${packages.length}): ${packages.map((pkg) => pkg.name).join(", ")}`);
};

const writeCommonJsMarker = (dir: string): void => {
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "package.json"), `${JSON.stringify({ type: "commonjs" }, null, "\t")}\n`);
};

if (isWatch) {
	const [esm, cjs] = await Promise.all([context(esmOptions), context(cjsOptions)]);
	writeCommonJsMarker("./dist/cjs");
	await Promise.all([esm.watch(), cjs.watch()]);
} else {
	const [esm, cjs] = await Promise.all([build(esmOptions), build(cjsOptions)]);
	writeCommonJsMarker("./dist/cjs");
	checkOutputs(esm.metafile as Metafile, "./dist", "esm");
	checkOutputs(cjs.metafile as Metafile, "./dist/cjs", "cjs");
	const typeSources = await buildTypes();
	checkNotices([
		...Object.keys((esm.metafile as Metafile).inputs),
		...Object.keys((cjs.metafile as Metafile).inputs),
		...typeSources,
	]);
}
