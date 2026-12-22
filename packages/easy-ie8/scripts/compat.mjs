// 旧版 Node 上验证 CLI 文件输入、同步 require 和 ESM 具名导入.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convert, createTransform, isReserved, transform } from "easy-ie8";

const input = "o.default";
const expected = 'o["default"]';
const dir = mkdtempSync(join(tmpdir(), "easy-ie8-"));
try {
	const file = join(dir, "input.js");
	writeFileSync(file, input);
	const output = execFileSync(process.execPath, ["bin/easy-ie8.js", file], {
		encoding: "utf8",
		timeout: 5000,
	});
	assert.equal(output, expected);
	await convert(file, { output: file });
	assert.equal(readFileSync(file, "utf8"), expected);
} finally {
	rmSync(dir, { recursive: true, force: true });
}

const require = createRequire(import.meta.url);
assert.equal(require("easy-ie8").transform(input), expected);
assert(isReserved("default"));
assert.equal(typeof createTransform, "function");
assert.equal(await convert({ code: input }), expected);
const source = 'var d=Object.defineProperty; d=other; d(exports,"__esModule",{value:true});';
assert.equal(transform(source, { moduleMarker: true }), source);
