import { describe, expect, it } from "vitest";

import { detectLanguage } from "./detect-code-lang";

/** Best of three, so one slow moment on a loaded machine does not fail a bound. */
const fastest = (run: () => void): number => {
	let elapsed = Number.POSITIVE_INFINITY;
	for (let attempt = 0; attempt < 3; attempt++) {
		const started = performance.now();
		run();
		elapsed = Math.min(elapsed, performance.now() - started);
	}
	return elapsed;
};

describe("detectLanguage", () => {
	it("names a language only on a decisive signal", () => {
		expect(detectLanguage("#!/bin/bash\necho hi")).toBe("bash");
		expect(detectLanguage('import { a } from "b";\nexport const c = await a();')).toBe("ts");
		expect(detectLanguage("FROM node:20\nRUN npm ci")).toBe("docker");
		expect(detectLanguage("  <!DOCTYPE html>\n<html><body></body></html>")).toBe("html");
		expect(detectLanguage("const x = 1;")).toBeUndefined();
	});

	it("counts Rust keywords indented or after a blank line, as before", () => {
		const rust = "use std::io;\n\nfn main() {\n    let x = 1;\n    match x {}\n}\n\nfn two() {}\n\nfn three() {}";
		expect(detectLanguage(rust)).toBe("rs");
		// Not indented and not after a blank line: no signal.
		expect(detectLanguage("x\nfn a\nx\nfn b\nx\nfn c\nx\nfn d")).toBeUndefined();
	});

	it("counts module syntax line by line, as the greedy pattern did", () => {
		// One match per line however many `import `s precede the last ` from`.
		expect(detectLanguage("import a, import b from 'c'")).toBe("ts");
		expect(detectLanguage("import a without the keyword after it")).toBeUndefined();
	});

	it("stays linear on blocks built to make its patterns backtrack", () => {
		const hostile = {
			"blank lines": `x${"\n".repeat(100_000)}y:`,
			"blank lines with spaces": `${" \n".repeat(100_000)}fn`,
			"unclosed brackets": "[".repeat(200_000),
			"unclosed tags": "<a".repeat(100_000),
			"imports without from": "import ".repeat(30_000),
			"consts without await": "const ".repeat(30_000),
		};
		for (const [name, code] of Object.entries(hostile)) {
			expect(
				fastest(() => detectLanguage(code)),
				name,
			).toBeLessThan(20);
		}
	});

	it("reads only the opening of a huge block", () => {
		const code = `#!/bin/bash\n${"echo x\n".repeat(50_000)}`;
		expect(fastest(() => detectLanguage(code))).toBeLessThan(20);
		expect(detectLanguage(code)).toBe("bash");
	});
});
