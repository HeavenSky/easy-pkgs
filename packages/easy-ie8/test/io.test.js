// 验证本地输入边界与调度行为.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { Readable, Writable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { spawnSync } = require("node:child_process");
const { convert, createTransform } = require("easy-ie8");

const cli = join(__dirname, "../bin/easy-ie8.js");
const pipe = (input, ...args) =>
	spawnSync(process.execPath, [cli, ...args], { input, encoding: "utf8", timeout: 5000 });
const run = (...args) => pipe("", ...args);

async function fixture(t, code) {
	const dir = await mkdtemp(join(tmpdir(), "easy-ie8-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const input = join(dir, "input.js"),
		output = join(dir, "out.js");
	await writeFile(input, code);
	return { input, output };
}

test("本地文件、字节流、字符串在 Node 和 CLI 的输出一致, 不执行源码", async t => {
	const js = '\uFEFF/* 中文 */\r\nthrow Error("不会执行"); obj.default;';
	const { input, output } = await fixture(t, js);
	const expected = js.replace("obj.default", 'obj["default"]');
	const bytes = Buffer.from(js);
	assert.equal(await convert(input), expected);
	assert.equal(await convert(Readable.from([bytes.subarray(0, 7), bytes.subarray(7)])), expected);
	assert.equal(await convert(Readable.from([js])), expected);
	assert.equal(await convert({ code: js }, { output }), expected);
	assert.equal(await readFile(output, "utf8"), expected);
	for (const result of [run(input), run("-c", js), run("--code", js), pipe(js), pipe(js, "-")]) {
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout, expected);
		assert.equal(result.stderr, "");
	}
});

test("管道可以配合转换开关和输出文件, 错误不污染 stdout", async t => {
	const { input, output } = await fixture(t, "");
	const marker = 'Object.defineProperty(exports,"__esModule",{value:true});';
	const fail = pipe(marker);
	assert.equal(fail.status, 1);
	assert.match(fail.stderr, /<stdin>:1:1:.*--module-marker/);
	assert.equal(fail.stdout, "");
	const result = pipe(marker, "--module-marker", "-o", output);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(await readFile(output, "utf8"), 'exports["__esModule"] = true;');
	for (const args of [
		["-c", "x", input],
		["--code", "x", "-"],
		[input, input],
	]) {
		assert.equal(run(...args).status, 1);
	}
	assert.equal(run("-c", "").stdout, "");
	assert.equal(pipe("", "-").stdout, "");
	const dom = 'Object.defineProperty(element,"value",desc);';
	const warned = pipe(dom);
	assert.equal(warned.status, 0);
	assert.equal(warned.stdout, dom);
	assert.match(warned.stderr, /1:1:.*Object\.defineProperty/);
	assert.match(warned.stderr, /保留了 1 处/);
});

test("Node pipeline 在完整脚本通过检查后才输出, 即使中文和声明被分块", async () => {
	const source = '/* 中文 */var d=Object.defineProperty;d(exports,"__esModule",{value:!0});';
	const chunks = Array.from(Buffer.from(source), b => Buffer.from([b]));
	let result = "";
	function pipeToText(stream, opts) {
		return pipeline(
			Readable.from(stream),
			createTransform(opts),
			new Writable({
				write(chunk, encoding, done) {
					result += chunk.toString();
					done();
				},
			})
		);
	}
	await assert.rejects(pipeToText(chunks, { filename: "app.js" }), /app.js:1:.*--module-marker/);
	await assert.rejects(pipeToText(["x.default;", "const bad = 1;"]), /ES5/);
	await assert.rejects(pipeToText([Buffer.from([255])]), /UTF-8/);
	assert.equal(result, "");
	await pipeToText(chunks, { moduleMarker: true });
	assert.equal(result, '/* 中文 */var d=Object.defineProperty;exports["__esModule"] = true;');
});

test("路径拒绝远程地址, 无效字节及超大输入不产生输出", async t => {
	const { input, output } = await fixture(t, "");
	await assert.rejects(convert("https://example.invalid/a.js", { output }), /仅支持本地/);
	await writeFile(input, new Uint8Array([255]));
	await assert.rejects(convert(input, { output }), /UTF-8/);
	await assert.rejects(
		convert(Readable.from([Buffer.alloc(8 * 1024 * 1024), "X"]), { output }),
		/8 MiB/
	);
	await assert.rejects(readFile(output), { code: "ENOENT" });
});

test("CLI 和 convert 默认覆盖输出, 支持原地转换, 失败时保留原文件", async t => {
	const js = 'Object.defineProperty(exports,"__esModule",{value:true});exports.default=42;';
	const { input, output } = await fixture(t, js);
	const failure = run(input, "-o", output);
	assert.equal(failure.status, 1);
	assert.match(failure.stderr, /input.js:1:1:.*--module-marker/);
	assert.equal(failure.stdout, "");
	await assert.rejects(readFile(output), { code: "ENOENT" });
	const ok = run("--module-marker", input, "-o", output);
	assert.equal(ok.status, 0, ok.stderr);
	assert.equal(ok.stdout, "");
	const text = await readFile(output, "utf8");
	assert.equal(text, 'exports["__esModule"] = true;exports["default"]=42;');
	assert.equal(run("--module-marker", input).stdout, text);
	await writeFile(input, "x.default;");
	const again = run(input, "-o", output);
	assert.equal(again.status, 0, again.stderr);
	assert.equal(again.stdout, "");
	assert.equal(await readFile(output, "utf8"), 'x["default"];');
	assert.equal(await readFile(input, "utf8"), "x.default;");
	await convert(input, { output: input });
	assert.equal(await readFile(input, "utf8"), 'x["default"];');
	await writeFile(input, "const modern = 1;");
	await assert.rejects(convert(input, { output }), /ES5/);
	assert.equal(await readFile(output, "utf8"), 'x["default"];');
	assert.equal(run(input, "-o", input).status, 1);
	assert.equal(await readFile(input, "utf8"), "const modern = 1;");
	await assert.rejects(convert({ code: "x" }, { output: tmpdir() }), /普通文件/);
});

test("CLI 无参数和帮助输出相同, 未知选项只报错", () => {
	const usage = run();
	assert.equal(usage.status, 0);
	assert.match(usage.stdout, /Usage:/);
	for (const arg of ["-h", "--help"]) assert.equal(run(arg).stdout, usage.stdout);
	const invalid = run("--unknown");
	assert.equal(invalid.status, 1);
	assert.equal(invalid.stdout, "");
	assert.doesNotMatch(invalid.stderr, /Usage:/);
});
