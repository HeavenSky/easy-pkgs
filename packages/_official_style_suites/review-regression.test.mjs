// 固定语料判定器的最小回归样例.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { regressedFrom } from "./baseline.mjs";
import { canon, compare } from "./comb.mjs";
import { makeCompiler } from "./compile.mjs";
import { extractWptPage } from "./extract.mjs";
import { postcssPasses } from "./postcss.mjs";
import { runPool } from "./pool.mjs";

const require = createRequire(import.meta.url);
const postcss = require("postcss");
const diff = (a, b) => compare(canon(a, postcss), canon(b, postcss));

test("semantic check preserves overlapping declaration and cascade order", () => {
	for (const [before, after] of [
		["a{line-height:2;font:12px serif}", "a{font:12px serif;line-height:2}"],
		["a{inset:0;top:1px}", "a{top:1px;inset:0}"],
		["a{border-image-source:none;border:0}", "a{border:0;border-image-source:none}"],
		["a{color:red}a{color:blue}", "a{color:blue}a{color:red}"],
		["a{&{color:red}color:blue}", "a{color:blue;&{color:red}}"],
		[
			"@layer x{a{color:red}}@layer y{#b{color:blue}}",
			"@layer y{#b{color:blue}}@layer x{a{color:red}}",
		],
		[".x:is(.a).b{color:red}.x.a.b{color:blue}", ".x.a.b{color:blue}.x:is(.a).b{color:red}"],
	])
		assert.ok(diff(before, after), before);
	assert.equal(diff("a{margin-left:1px;color:red}", "a{color:red;margin-left:1px}"), null);
	assert.equal(diff("a{color:red}#a{color:blue}", "#a{color:blue}a{color:red}"), null);
});

test("semantic check normalizes syntax without discarding significant tokens", () => {
	assert.equal(
		diff(
			"a > b { color:#FFF; opacity:0.5; content:'a  b'; }",
			'a>b{color:#ffffff;opacity:.5;content:"a  b"}'
		),
		null
	);
	for (const [before, after] of [
		['[title="a  b"]{color:red}', '[title="a b"]{color:red}'],
		['a{content:"a  b"}', 'a{content:"a b"}'],
		[".x :is(.y){color:red}", ".x:is(.y){color:red}"],
		["svg|linearGradient{color:red}", "svg|lineargradient{color:red}"],
		["a{--x:foo/**/bar}", "a{--x:foobar}"],
		["a{width:calc((0px) + 1px)}", "a{width:calc((0) + 1px)}"],
	])
		assert.ok(diff(before, after), before);
});

test("WPT reads literal calls in script nodes and preserves stable IDs", () => {
	const rel = "css/css-nesting/example.html";
	const kept = '<script>test_valid_value("color", "red", ["red"]);</script>';
	const bogus =
		'<!-- <script>test_valid_value("color", "blue");</script> -->' +
		'<script>const message = `test_valid_value("color", "black")`; test_valid_value("color", "r" + "ed");</script>';
	const styles = "<style>a{color:red}</style>";
	const original = extractWptPage(rel, bogus + kept + styles);
	assert.deepEqual(
		original.map(c => c.src),
		["a{color: red}", "a{color:red}"]
	);
	const extended = extractWptPage(
		rel,
		styles + '<script>test_invalid_value("color", "none")</script>' + kept
	);
	assert.ok(original.every(c => extended.some(current => current.id === c.id)));
});

test("preprocessors accept corpus Sass helpers and ordinary Less URL values", async () => {
	const compile = makeCompiler(require("sass"), require("less"));
	const css = await compile(
		{
			syntax: "scss",
			entry: "case/input.scss",
			files: [["case/_palette.scss", "$accent: red;"]],
		},
		'@use "palette"; a{color:palette.$accent}'
	);
	assert.match(css, /color: red/);
	const less = await compile(
		{ syntax: "less", file: "example.less" },
		"a{background:url(https://example.invalid/a.png)}"
	);
	assert.match(less, /https:\/\/example\.invalid\/a\.png/);
});

test("PostCSS compares subparsers on the original selector and value", () => {
	assert.equal(
		postcssPasses({ syntax: "css", src: "a/* keep */ > b {color: red/* keep */ blue;}" }),
		true
	);
});

test("worker setup errors reject the run and ready case errors are recorded", async () => {
	const cases = [{ id: "one" }, { id: "two" }];
	await assert.rejects(
		runPool(cases, new URL("./missing-fixture.mjs", import.meta.url), {}, { size: 1 }),
		/Worker initialization failed/
	);
	const lateSetup = new URL(
		"data:text/javascript," +
			encodeURIComponent(
				'export const setup = async () => { await new Promise(r => setTimeout(r, 250)); return () => ({ level: "pass" }); };'
			)
	);
	await assert.rejects(
		runPool(cases, lateSetup, {}, { size: 1, startupTimeout: 50 }),
		/Worker startup timed out/
	);
	const checker = new URL(
		"data:text/javascript," +
			encodeURIComponent(
				'export const setup = () => c => { if (c.id === "one") throw new Error("Example"); return { level: "pass" }; };'
			)
	);
	assert.deepEqual(
		(await runPool(cases, checker, {}, { size: 1 })).map(r => r.level),
		["crash", "pass"]
	);
	const lateCase = new URL(
		"data:text/javascript," +
			encodeURIComponent(
				'export const setup = () => async c => { if (c.id === "one") await new Promise(r => setTimeout(r, 250)); return { level: "pass" }; };'
			)
	);
	assert.deepEqual(
		(await runPool(cases, lateCase, {}, { size: 1, timeout: 100 })).map(r => r.level),
		["timeout", "pass"]
	);
});

test("failure depth gate catches degradation and new crashes or timeouts", () => {
	assert.equal(regressedFrom("outline", "crash"), true);
	assert.equal(regressedFrom("outline", "timeout"), true);
	assert.equal(regressedFrom("semantic", "idempotent"), true);
	assert.equal(regressedFrom("parse", "outline"), false);
	assert.equal(regressedFrom("timeout", "timeout"), false);
});
