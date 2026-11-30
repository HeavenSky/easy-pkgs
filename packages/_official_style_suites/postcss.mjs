// postcss 栈(stylelint 所用: postcss / postcss-scss / postcss-less / postcss-sass)对同一用例的判定, 作为 easy-gonz 的对标线.
// 通过 = 能解析 + 原样写回 + 每个选择器与声明值经 postcss-selector-parser / postcss-value-parser 逐字还原.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export function postcssReference(c) {
	const postcss = require("postcss");
	const syntax = { css: postcss, scss: require("postcss-scss"), less: require("postcss-less") }[
		c.syntax
	];
	// postcss-sass 在官方语料上几乎全部失败, 不安装, 缩进 Sass 视为 postcss 不通过
	if (!syntax) return null;
	try {
		const root = syntax.parse(c.src, { from: undefined });
		const lossless = (c.syntax === "css" ? root.toString() : root.toString(syntax)) === c.src;
		return { root, lossless };
	} catch {
		return null;
	}
}

export function postcssPasses(c, reference = postcssReference(c)) {
	if (!reference?.lossless) return false;
	try {
		const selectorParser = require("postcss-selector-parser");
		const valueParser = require("postcss-value-parser");
		let ok = true;
		reference.root.walkRules(n => {
			const raw = n.raws.selector?.raw ?? n.selector;
			if (ok && selectorParser().processSync(raw, { lossless: true }) !== raw) ok = false;
		});
		reference.root.walkDecls(n => {
			const raw = n.raws.value?.raw ?? n.value;
			if (ok && valueParser(raw).toString() !== raw) ok = false;
		});
		return ok;
	} catch {
		return false;
	}
}
