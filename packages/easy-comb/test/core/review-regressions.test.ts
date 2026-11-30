// 覆盖排序语义、配置检测与 lint 的关键回归.
import assert from "node:assert/strict";
import Comb from "../../src/csscomb.ts";
import { propertiesConflict } from "../../src/property-effects.ts";

describe("审查回归", function () {
	it("保留简写、逻辑属性和 all 可能覆盖的分写", async function () {
		assert.equal(propertiesConflict("font", "line-height"), true);
		assert.equal(propertiesConflict("inset", "top"), true);
		assert.equal(propertiesConflict("border", "border-image-width"), true);
		assert.equal(propertiesConflict("margin-inline-start", "margin-left"), true);
		assert.equal(propertiesConflict("margin-right", "margin-left"), false);
		assert.equal(propertiesConflict("ALL", "color"), true);
		assert.equal(propertiesConflict("all", "--x"), false);
		assert.equal(propertiesConflict("all", "direction"), false);
		const comb = new Comb({ "sort-order": ["all", "margin", "margin-left", "color"] });
		const output = await comb.processString(
			"a{margin-left:10px;margin:0;color:red;all:initial}"
		);
		assert.ok(output.indexOf("margin-left") < output.indexOf("margin:"));
		assert.ok(output.indexOf("color:") < output.indexOf("all:"));
	});

	it("保留嵌套规则、SCSS 条件块和未知 mixin 的覆盖顺序", async function () {
		const comb = new Comb({ "sort-order": ["margin-left", "color", "$include"] });
		for (const [source, syntax] of [
			["a{&{color:blue}color:red}", "css"],
			["a{@if true {margin:0}margin-left:10px}", "scss"],
			["@mixin tint{color:red}a{@include tint;color:blue}", "scss"],
			['@import "palette";a{.tint();color:blue}', "less"],
		]) {
			assert.equal(await comb.processString(source, { syntax }), source);
		}
		assert.equal(
			await new Comb({ "sort-order": ["$include", "color"] }).processString(
				".tint(){border:0}a{color:red;.tint();}",
				{ syntax: "less" }
			),
			".tint(){border:0}a{.tint();color:red;}"
		);
	});

	it("保留有损 AST 的原文，给移位的自定义属性补分号", async function () {
		const source = "a{--x:[red;green];color:red}";
		assert.equal(await new Comb({}).processString(source), source);
		assert.equal(
			await new Comb({ "sort-order": ["--x", "color"] }).processString(
				"a{color:red;--x:{foo}}"
			),
			"a{--x:{foo};color:red;}"
		);
	});

	it("保留注释换行、数学表达式、元素名与 Sass 继承目标", async function () {
		const comb = new Comb("csscomb");
		assert.match(
			await comb.processString("svg|linearGradient{width:calc((0px) + 1px)}"),
			/svg\|linearGradient/
		);
		assert.match(
			await comb.processString("a{width:calc((0px) + 1px)}"),
			/calc\(\(0px\) \+ 1px\)/
		);
		assert.match(
			await comb.processString("h1{} .a{@extend h1;}", { syntax: "scss" }),
			/^h1\s*\{/
		);
		assert.match(
			await new Comb({ "space-before-opening-brace": " " }).processString(
				".x() when (1 = 1) // keep\n{color:red}",
				{ syntax: "less" }
			),
			/\/\/ keep\n\{/
		);
		assert.match(
			await new Comb({ "space-before-closing-brace": " " }).processString(
				"a{color:red; // keep\n}",
				{ syntax: "scss" }
			),
			/\/\/ keep\n\}/
		);
		assert.match(
			await new Comb({ "sort-order": ["color", "width"] }).processString(
				"a{width:1px;color:red; // keep\n}",
				{ syntax: "scss" }
			),
			/\/\/ keep[ \t]*\n/
		);
	});

	it("lint 报告纯插入位置与文件名，跳过 Sass 分隔符及 SCSS 嵌套属性块", async function () {
		const comb = new Comb({ "always-semicolon": true, "eof-newline": true });
		const errors = await comb.lintString("a{color:red;}", { filename: "example.css" });
		assert.deepEqual(
			errors.map(e => [e.option, e.line, e.column, e.filename]),
			[["eof-newline", 1, 14, "example.css"]]
		);
		const semi = new Comb({ "always-semicolon": true });
		assert.deepEqual(await semi.lintString("a\n  color: red", { syntax: "sass" }), []);
		assert.deepEqual(await semi.lintString("a{font:{family:serif;}}", { syntax: "scss" }), []);
		await assert.rejects(new Comb().lintPath("missing-review-fixture.css"), { code: "ENOENT" });
	});

	it("拒绝非法配置，将可检测的 false 和 tab 缩进用于真实配置", async function () {
		assert.throws(
			() => new Comb([] as unknown as Record<string, unknown>),
			/Config must be an object/
		);
		assert.throws(() => new Comb({ syntax: { ".sample": "invalid" } }), /invalid.+sample/);
		const source = "a{\n\tcolor:red\n}";
		const detected = Comb.detectInString(source, ["always-semicolon", "block-indent"]);
		assert.deepEqual(detected, { "always-semicolon": false, "block-indent": "\t" });
		const comb = new Comb({
			"always-semicolon": true,
			"space-before-closing-brace": "\n",
		}).configure(detected);
		assert.equal(await comb.processString(source), source);
		assert.equal(
			Comb.detectInString("a{b:c; d:e}z{}", ["space-between-declarations"])[
				"space-between-declarations"
			],
			" "
		);
		assert.doesNotThrow(() =>
			Comb.detectInString(
				"a{} :is(.b >){color:red} a{&{color:red}-webkit-transform:rotate(0)}"
			)
		);
	});

	it("一次处理相邻 tab、Sass EOF 和紧跟导入的规则", async function () {
		assert.equal(
			await new Comb({ "tab-size": 1 }).processString("a{\t\tcolor:red}"),
			"a{  color:red}"
		);
		assert.equal(
			await new Comb({ "eof-newline": false }).processString("a\n  color: red\n", {
				syntax: "sass",
			}),
			"a\n  color: red"
		);
		assert.equal(
			await new Comb({ "lines-between-rulesets": 1 }).processString(
				'@import "a.css";a{color:red}'
			),
			'@import "a.css";\n\na{color:red}'
		);
	});

	it("缩进 Sass 的二元运算换行保持幂等", async function () {
		const source = "$a: b\n+ c\nd\n  e: $a\n";
		const comb = new Comb("csscomb");
		const output = await comb.processString(source, { syntax: "sass" });
		assert.equal(output, "$a: b\n+ c\n\nd\n  e: $a\n");
		assert.equal(await comb.processString(output, { syntax: "sass" }), output);
	});
});
