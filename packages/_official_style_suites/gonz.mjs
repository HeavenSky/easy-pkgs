// easy-gonz 官方测试集判定: 每条非非法用例要能解析(parse), toString() 逐字还原输入(roundtrip),
// 且结构大纲与参考解析器一致(outline, 见 outline.mjs; 缩进 Sass 没有参考解析器, 参考解析器失败的用例不判此级).
// 汇总表另列与 postcss 栈的差集(postcss 通过而 easy-gonz 不通过的用例数, 见 postcss.mjs), 目标是清零; 差集只作进度指标, 回退由基线负责.
// 用法: node gonz.mjs [--update] [--gap 语料名](列出该语料的差集用例); 基线为 packages/easy-gonz/test/official-baseline.json.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { report, summarize } from "./baseline.mjs";
import { compareOutline } from "./outline.mjs";
import { postcssPasses, postcssReference } from "./postcss.mjs";
import { isCaseSuite, loadCases } from "./extract.mjs";
import { runPool } from "./pool.mjs";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../packages/easy-gonz");

export function setup({ pkg }) {
	const gonzales = createRequire(import.meta.url)(pkg);
	const judge = (c, reference) => {
		let ast;
		try {
			ast = gonzales.parse(c.src, { syntax: c.syntax });
		} catch {
			return "parse";
		}
		if (ast.toString() !== c.src) return "roundtrip";
		if (c.syntax === "sass") return "pass";
		return compareOutline(ast, c, reference).level === "diff" ? "outline" : "pass";
	};
	return c => {
		const reference = postcssReference(c);
		return { level: judge(c, reference), postcss: postcssPasses(c, reference) };
	};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	let gapSuite;
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--help" || args[i] === "-h") {
			console.log(
				readFileSync(fileURLToPath(import.meta.url), "utf8")
					.split("\n")
					.slice(0, 4)
					.map(line => line.replace(/^\/\/ /, ""))
					.join("\n")
			);
			process.exit(0);
		}
		if (args[i] === "--update") continue;
		if (args[i] !== "--gap" || gapSuite !== undefined || !isCaseSuite(args[i + 1])) {
			console.error(
				"参数无效: " + args[i] + (args[i] === "--gap" ? " 需要一个已知的语料名." : "")
			);
			process.exit(1);
		}
		gapSuite = args[++i];
	}
	const cases = loadCases().filter(c => c.valid !== false);
	const results = await runPool(cases, import.meta.url, { pkg });
	const extra = {};
	cases.forEach((c, i) => {
		const row = (extra[c.suite] ??= { "postcss 通过": 0, "postcss 差集": 0 });
		if (!results[i].postcss) return;
		row["postcss 通过"]++;
		if (results[i].level !== "pass") {
			row["postcss 差集"]++;
			if (c.suite === gapSuite) console.log(results[i].level, c.id);
		}
	});
	const ok = report(
		"easy-gonz 官方测试集",
		summarize(cases, results),
		path.join(pkg, "test/official-baseline.json"),
		process.argv.includes("--update"),
		extra
	);
	process.exitCode = ok ? 0 : 1;
}
