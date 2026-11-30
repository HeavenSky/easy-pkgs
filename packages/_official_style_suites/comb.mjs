// easy-comb 官方测试集判定, 用内置 csscomb 预设, 只判 easy-gonz 能无损解析的非非法用例:
// crash(格式化抛错) / timeout / reparse(输出不能再解析) / idempotent(再格式化一次结果变了) / semantic(编译后样式变了).
// 语义对照: scss / sass 用 dart-sass 编译, less 用 less 编译, css 直接比较; 原输入无法编译或建立参考树时记录 unchecked.
// 用法: node comb.mjs [--update]; 基线为 packages/easy-comb/test/official-baseline.json.
// node comb.mjs --per-option: 每个选项单独开启, 每种语法等距抽样跑, 只出报告, 用于定位出问题的选项.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { report, summarize } from "./baseline.mjs";
import { loadCases, loadSassFiles } from "./extract.mjs";
import { runPool } from "./pool.mjs";
import { propertiesConflict } from "../easy-comb/src/property-effects.ts";
import { makeCompiler } from "./compile.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, "../../packages/easy-comb");
const require = createRequire(import.meta.url);

const selectorParser = require("postcss-selector-parser");
const valueParser = require("postcss-value-parser");
const lengthZero = /^[+-]?(?:0+(?:\.0+)?|\.0+)(?:cm|em|ex|pt|px)$/i;

function string(inner) {
	return inner.replace(/\\([\s\S])/g, (escape, ch) => (ch === '"' || ch === "'" ? ch : escape));
}

function selector(raw, parser) {
	let root;
	try {
		root = parser().astSync(raw);
	} catch {
		return ["raw", raw.trim()];
	}
	function encode(nodes) {
		return nodes
			.filter(node => node.type !== "comment")
			.map(node => {
				if (node.type === "combinator") return ["combinator", node.value.trim() || " "];
				if (node.type === "attribute")
					return [
						"attribute",
						node.namespace,
						node.attribute,
						node.operator,
						node.value,
						node.insensitive,
						node.raws?.insensitiveFlag || "",
					];
				return [node.type, node.namespace, node.value, node.nodes && encode(node.nodes)];
			});
	}
	return encode(root.nodes);
}

function value(raw, { custom = false, lengths = false, important = false } = {}) {
	const nodes = valueParser(raw).nodes;
	const significant = nodes.filter(node => node.type !== "space" && node.type !== "comment");
	const last = significant.at(-1);
	let suffix = null;
	if (!important && last?.type === "word") {
		if (/^!important$/i.test(last.value)) suffix = last;
		else if (/^important$/i.test(last.value) && significant.at(-2)?.value === "!")
			suffix = significant.at(-2);
	}
	function encode(parts, inFunction = false, opaque = false) {
		const result = [];
		let spaced = false;
		for (const node of parts) {
			if (node === suffix) break;
			if (node.type === "comment") continue;
			if (node.type === "space") {
				spaced = true;
				continue;
			}
			if (spaced && result.length) result.push(["space"]);
			spaced = false;
			if (node.type === "function") {
				const url = opaque || node.value.toLowerCase() === "url";
				result.push([
					"function",
					node.value,
					Boolean(node.unclosed),
					encode(node.nodes, true, url),
				]);
			} else if (node.type === "string") {
				result.push(["string", string(node.value), Boolean(node.unclosed)]);
			} else if (node.type === "div") {
				result.push(
					custom && !opaque
						? ["div", node.value, Boolean(node.before), Boolean(node.after)]
						: ["div", node.value]
				);
			} else {
				let word = node.value;
				if (!custom && !opaque && node.type === "word") {
					if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(word)) {
						word = word.toLowerCase();
						if (word.length <= 5)
							word = `#${word.slice(1).replace(/./g, ch => ch + ch)}`;
					}
					word = word.replace(/^([+-]?)0+\.(?=\d)/, "$1.");
					if (lengths && !inFunction && lengthZero.test(word)) word = "0";
				}
				result.push([node.type, word]);
			}
		}
		return result;
	}
	return { tokens: encode(nodes), important: important || suffix !== null };
}

const compareSpecificity = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function specificity(raw, parser) {
	let list;
	try {
		list = parser().astSync(raw).nodes;
	} catch {
		return null;
	}
	function of(selector) {
		const total = [0, 0, 0];
		for (const node of selector.nodes) {
			if (node.type === "id") total[0]++;
			else if (node.type === "class" || node.type === "attribute") total[1]++;
			else if (node.type === "tag") total[2]++;
			else if (node.type === "nesting") return null;
			else if (node.type === "pseudo") {
				const name = node.value.toLowerCase();
				if (name === ":where") continue;
				if ([":is", ":not", ":has", ":matches"].includes(name)) {
					const inner = (node.nodes ?? []).map(of);
					if (!inner.length || inner.includes(null)) return null;
					const max = inner.sort(compareSpecificity).at(-1);
					for (let i = 0; i < total.length; i++) total[i] += max[i];
				} else {
					if (node.nodes?.length) return null;
					if (
						name.startsWith("::") ||
						/^:(before|after|first-line|first-letter)$/.test(name)
					)
						total[2]++;
					else total[1]++;
				}
			}
		}
		return total;
	}
	const values = list.map(of);
	if (!values.length || values.includes(null)) return null;
	values.sort(compareSpecificity);
	return [values[0], values.at(-1)];
}

export function canon(css, postcss, parser = selectorParser) {
	const declarations = [];
	const statements = [];
	const layers = [];
	function walk(nodes, context = [], simpleRule = null) {
		const local = [];
		function flush() {
			// 连续声明内, 完全相同的重复项以最后一条为准.
			const seen = new Set();
			for (let i = local.length - 1; i >= 0; i--) {
				if (seen.has(local[i].key)) local[i] = null;
				else seen.add(local[i].key);
			}
			for (const decl of local) if (decl) declarations.push(decl);
			local.length = 0;
		}
		for (const node of nodes ?? []) {
			if (node.type === "comment") continue;
			if (node.type === "decl") {
				const custom = node.prop.startsWith("--");
				const property = custom ? node.prop : node.prop.toLowerCase();
				const v = value(node.raws.value?.raw ?? node.value, {
					custom,
					important: node.important,
					lengths: !custom && !/^(?:-(?:webkit|moz|ms|o)-)?flex$/.test(property),
				});
				local.push({
					key: JSON.stringify([context, property, v.tokens, v.important]),
					property,
					important: v.important,
					rule: simpleRule,
				});
				continue;
			}
			flush();
			if (node.type === "rule") {
				const raw = node.raws.selector?.raw ?? node.selector;
				walk(
					node.nodes,
					[...context, ["rule", selector(raw, parser)]],
					context.length ? null : raw
				);
			} else if (node.type === "atrule") {
				const name = node.name.toLowerCase();
				const params = value(node.raws.params?.raw ?? node.params).tokens;
				const sub = [...context, ["at", name, params, Boolean(node.nodes)]];
				if (name === "layer") layers.push(JSON.stringify(sub));
				if (!node.nodes || !node.nodes.some(child => child.type !== "comment"))
					statements.push(JSON.stringify(sub));
				walk(node.nodes, sub);
			}
		}
		flush();
	}
	walk(postcss.parse(css).nodes);
	return { declarations, statements, layers };
}

export function compare(before, after, parser = selectorParser) {
	for (const name of ["layers", "statements"]) {
		const first = before[name],
			second = after[name];
		const length = Math.max(first.length, second.length);
		for (let i = 0; i < length; i++)
			if (first[i] !== second[i]) return (first[i] ?? "<无>") + " → " + (second[i] ?? "<无>");
	}
	const positions = new Map();
	const a = after.declarations,
		b = before.declarations;
	for (let i = 0; i < a.length; i++) {
		const matches = positions.get(a[i].key) ?? [];
		matches.push(i);
		positions.set(a[i].key, matches);
	}
	const seen = new Map();
	const order = [];
	for (const entry of b) {
		const occurrence = seen.get(entry.key) ?? 0;
		const position = positions.get(entry.key)?.[occurrence];
		if (position === undefined) return "已删除或改写: " + entry.key;
		seen.set(entry.key, occurrence + 1);
		order.push(position);
	}
	if (a.length !== b.length) {
		const added = a.find(entry => positions.get(entry.key).length > (seen.get(entry.key) ?? 0));
		return "已新增: " + added.key;
	}
	if (order.every((position, index) => position === index)) return null;

	const specificities = new Map();
	function getSpecificity(rule) {
		if (!rule) return null;
		if (!specificities.has(rule)) specificities.set(rule, specificity(rule, parser));
		return specificities.get(rule);
	}
	const originalByOutput = Array(order.length);
	for (let i = 0; i < order.length; i++) originalByOutput[order[i]] = i;
	let maxSeen = -1;
	for (let i = 0; i < b.length; i++) {
		for (let position = order[i] + 1; position <= maxSeen; position++) {
			const previous = originalByOutput[position];
			if (previous >= i) continue;
			const x = b[previous],
				y = b[i];
			if (x.important !== y.important || !propertiesConflict(x.property, y.property))
				continue;
			const sx = getSpecificity(x.rule),
				sy = getSpecificity(y.rule);
			if (
				sx &&
				sy &&
				(compareSpecificity(sx[1], sy[0]) < 0 || compareSpecificity(sy[1], sx[0]) < 0)
			)
				continue;
			return "先后颠倒: " + x.key + " / " + y.key;
		}
		maxSeen = Math.max(maxSeen, order[i]);
	}
	return null;
}

export async function setup({ config }) {
	const { default: Comb } = await import(pathToFileURL(path.join(pkg, "src/csscomb.ts")));
	const gonzales = createRequire(path.join(pkg, "package.json"))("easy-gonz"); // 与 easy-comb 运行时用同一份解析器
	const postcss = require("postcss");
	const parser = require("postcss-selector-parser");
	const sass = require("sass");
	const less = require("less");
	const comb = new Comb(config ?? "csscomb");
	const compile = makeCompiler(sass, less, loadSassFiles());

	return async c => {
		try {
			if (gonzales.parse(c.src, { syntax: c.syntax }).toString() !== c.src)
				return { level: "skip" };
		} catch {
			return { level: "skip" };
		}
		let out;
		try {
			out = await comb.processString(c.src, { syntax: c.syntax });
		} catch (e) {
			return { level: "crash", error: String(e.message).split("\n")[0].slice(0, 160) };
		}
		try {
			gonzales.parse(out, { syntax: c.syntax });
		} catch {
			return { level: "reparse" };
		}
		if ((await comb.processString(out, { syntax: c.syntax })) !== out)
			return { level: "idempotent" };

		let before;
		try {
			before = canon(await compile(c, c.src), postcss);
		} catch {
			return { level: "unchecked" };
		}
		if (out === c.src) return { level: "pass" };
		let after;
		try {
			after = canon(await compile(c, out), postcss);
		} catch (e) {
			return {
				level: "semantic",
				error: "输出编译失败: " + String(e.message).split("\n")[0].slice(0, 120),
			};
		}
		const diff = compare(before, after, parser);
		if (!diff) return { level: "pass" };
		return { level: "semantic", error: diff.slice(0, 200) };
	};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const all = loadCases().filter(c => c.valid !== false);
	if (process.argv.includes("--per-option")) {
		const { default: Comb } = await import(pathToFileURL(path.join(pkg, "src/csscomb.ts")));
		const preset = Comb.getConfig("csscomb");
		const SAMPLE = 500;
		const sample = [];
		for (const syntax of ["css", "scss", "sass", "less"]) {
			const list = all.filter(c => c.syntax === syntax);
			const step = Math.max(1, list.length / SAMPLE);
			for (let k = 0; k < Math.min(SAMPLE, list.length); k++)
				sample.push(list[Math.floor(k * step)]);
		}
		const rows = {};
		const fileOnly = new Set(["exclude", "lint", "verbose", "syntax", "template"]);
		let sortControl;
		for (const [name, val] of Object.entries(preset)) {
			if (fileOnly.has(name)) {
				rows[name] = { 入口: "文件或 CLI" };
				continue;
			}
			const withSort = name === "sort-order-fallback";
			if (withSort) {
				sortControl = await runPool(
					sample,
					import.meta.url,
					{ config: { "sort-order": preset["sort-order"] } },
					{ timeout: 10000 }
				);
			}
			const results = await runPool(
				sample,
				import.meta.url,
				{
					config: {
						...(withSort && { "sort-order": preset["sort-order"] }),
						[name]: val,
					},
				},
				{ timeout: 10000 }
			);
			const row = (rows[name] = { 用例: results.length });
			if (withSort) row.对照 = "sort-order";
			for (const [i, r] of results.entries()) {
				if (withSort && r.level === sortControl[i].level) continue;
				if (r.level !== "pass" && r.level !== "skip")
					row[r.level] = (row[r.level] || 0) + 1;
			}
		}
		console.table(rows);
	} else {
		const results = await runPool(all, import.meta.url, {}, { timeout: 10000 });
		const judged = all.filter((c, i) => results[i].level !== "skip");
		const kept = results.filter(r => r.level !== "skip");
		const ok = report(
			"easy-comb 官方测试集(只计 easy-gonz 能无损解析的用例)",
			summarize(judged, kept),
			path.join(pkg, "test/official-baseline.json"),
			process.argv.includes("--update"),
			Object.fromEntries(
				[...new Set(judged.map(c => c.suite))].map(suite => [
					suite,
					{
						语义未检查: kept.filter(
							(r, i) => r.level === "unchecked" && judged[i].suite === suite
						).length,
					},
				])
			)
		);
		if (process.argv.includes("--verbose")) {
			for (const r of kept) if (r.level !== "pass") console.log(r.level, r.id, r.error ?? "");
		}
		process.exitCode = ok ? 0 : 1;
	}
}
