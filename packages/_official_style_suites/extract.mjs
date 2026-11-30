// 从已下载的官方语料抽取统一格式的用例 {id, suite, syntax, valid, group, src, file?}, 结果缓存在 .cache/official/ 下.
// valid: true = 官方判定合法, false = 官方判定非法(不参与判定), null = 未经官方标注(WPT <style> 块).
// 下载内容只当文本读取, 不执行其中任何 JS.
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseJs } from "acorn";
import { simple as walkJs } from "acorn-walk";
import { parse as parseHtml } from "parse5";
import { cacheRoot, fetchAll, suiteDir, suites } from "./fetch.mjs";

// 颜色文件是生成的排列组合, 每个文件等距抽样; 改动会使用例 id 集合变化, 须同时更新各包基线
const COLOR_SAMPLE = 100;
const EXTRACT_VERSION = 2;
const sources = new Map([
	["css-parsing-tests", "css-parsing-tests"],
	["less", "less"],
	["sass-spec-sass", "sass-spec"],
	["sass-spec-scss", "sass-spec"],
	["wpt-parsing", "wpt"],
	["wpt-style", "wpt"],
]);

export function isCaseSuite(name) {
	return sources.has(name);
}

export function caseSuiteVersion(name) {
	const repo = sources.get(name);
	return repo ? { corpus: suites[repo].commit, extraction: EXTRACT_VERSION } : {};
}

function walk(dir, fn, rel = "") {
	for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
		a.name < b.name ? -1 : 1
	)) {
		const r = rel ? `${rel}/${ent.name}` : ent.name;
		if (ent.isDirectory()) walk(path.join(dir, ent.name), fn, r);
		else if (ent.isFile()) fn(path.join(dir, ent.name), r);
	}
}

function cssParsingTests(dir) {
	const out = [];
	for (const f of readdirSync(dir)
		.filter(x => x.endsWith(".json"))
		.sort()) {
		// 输入是字节流与编码协商, 与文本解析器无关
		if (f === "stylesheet_bytes.json") continue;
		const name = f.slice(0, -5);
		const arr = JSON.parse(readFileSync(path.join(dir, f), "utf8"));
		let pairs = [];
		for (let i = 0; i < arr.length; i += 2) pairs.push([arr[i], arr[i + 1], i / 2]);
		const isColor = name.startsWith("color_");
		if (isColor && pairs.length > COLOR_SAMPLE) {
			const step = pairs.length / COLOR_SAMPLE;
			pairs = Array.from({ length: COLOR_SAMPLE }, (_, k) => pairs[Math.floor(k * step)]);
		}
		for (const [input, expected, idx] of pairs) {
			let src;
			if (["stylesheet", "rule_list", "one_rule"].includes(name)) src = input;
			else if (["declaration_list", "one_declaration", "blocks_contents"].includes(name))
				src = `a{${input}}`;
			else if (["component_value_list", "one_component_value"].includes(name) || isColor)
				src = `a{b:${input}}`;
			else if (name === "An+B") src = `:nth-child(${input}){}`;
			else continue;
			const valid = expected !== null && !JSON.stringify(expected).includes('"error"');
			out.push({
				id: `css-parsing-tests:${name}#${idx}`,
				suite: "css-parsing-tests",
				syntax: "css",
				valid,
				group: isColor ? "color_*" : name,
				src,
			});
		}
	}
	return out;
}

const WPT_HELPERS = {
	test_valid_value: { n: 2, mk: ([p, v]) => `a{${p}: ${v}}`, valid: true, kind: "value" },
	test_invalid_value: { n: 2, mk: ([p, v]) => `a{${p}: ${v}}`, valid: false, kind: "value" },
	test_valid_selector: { n: 1, mk: ([s]) => `${s}{}`, valid: true, kind: "selector" },
	test_invalid_selector: { n: 1, mk: ([s]) => `${s}{}`, valid: false, kind: "selector" },
	test_valid_rule: { n: 1, mk: ([r]) => r, valid: true, kind: "rule" },
	test_invalid_rule: { n: 1, mk: ([r]) => r, valid: false, kind: "rule" },
	test_keyframes_name_valid: {
		n: 1,
		mk: ([k]) => `@keyframes ${k}{}`,
		valid: true,
		kind: "keyframes-name",
	},
	test_keyframes_name_invalid: {
		n: 1,
		mk: ([k]) => `@keyframes ${k}{}`,
		valid: false,
		kind: "keyframes-name",
	},
};

function textOf(node, html) {
	const { startTag, endTag } = node.sourceCodeLocation ?? {};
	return startTag ? html.slice(startTag.endOffset, endTag?.startOffset) : "";
}

function literal(node) {
	if (node.type === "Literal" && typeof node.value === "string") return node.value;
	if (node.type === "TemplateLiteral" && !node.expressions.length)
		return node.quasis[0].value.cooked;
	return null;
}

export function extractWptPage(rel, html) {
	const out = [];
	const seen = new Set();
	const style =
		!rel.includes("/parsing/") &&
		!rel.includes("crashtests") &&
		/^css\/(css-nesting|css-syntax|mediaqueries|selectors)\//.test(rel);
	function add(suite, group, valid, src) {
		const hash = createHash("sha256")
			.update(JSON.stringify([valid, src]))
			.digest("hex")
			.slice(0, 32);
		const id = suite + ":" + rel + "#" + group + ":" + hash;
		if (seen.has(id)) return;
		seen.add(id);
		out.push({ id, suite, syntax: "css", valid, group, src });
	}
	function visit(node) {
		if (node.tagName === "script" && node.namespaceURI === "http://www.w3.org/1999/xhtml") {
			const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
			const type = (attrs.get("type") ?? "").trim().toLowerCase();
			if (
				attrs.has("src") ||
				(type &&
					type !== "module" &&
					!/^(?:text|application)\/(?:java|ecma)script$/.test(type))
			)
				return;
			let script;
			try {
				script = parseJs(textOf(node, html), {
					ecmaVersion: "latest",
					sourceType: type === "module" ? "module" : "script",
				});
			} catch (error) {
				if (error instanceof SyntaxError) return;
				throw error;
			}
			walkJs(script, {
				CallExpression(call) {
					if (
						call.callee.type !== "Identifier" ||
						!Object.hasOwn(WPT_HELPERS, call.callee.name)
					)
						return;
					const helper = WPT_HELPERS[call.callee.name];
					const args = call.arguments.slice(0, helper.n).map(literal);
					if (args.length === helper.n && args.every(value => value !== null))
						add("wpt-parsing", helper.kind, helper.valid, helper.mk(args));
				},
			});
		} else if (style && node.tagName === "style") {
			const src = textOf(node, html);
			if (src.trim()) add("wpt-style", rel.split("/")[1], null, src);
		}
		for (const child of node.childNodes ?? []) visit(child);
	}
	visit(parseHtml(html, { sourceCodeLocationInfo: true }));
	return out;
}

function wpt(dir) {
	const out = [];
	walk(path.join(dir, "css"), (full, rel) => {
		if (/\.html?$/.test(rel))
			out.push(...extractWptPage("css/" + rel, readFileSync(full, "utf8")));
	});
	return out;
}

// HRX: 边界为 "<" "="+ ">", 长度由首个边界决定; 边界前的那个换行不属于文件内容
function parseHrx(text) {
	const m = /^<=+>/.exec(text);
	if (!m) return [];
	const parts = text.split("\n" + m[0]);
	parts[0] = parts[0].slice(m[0].length);
	const files = [];
	for (const p of parts) {
		const nl = p.indexOf("\n");
		const head = nl < 0 ? p : p.slice(0, nl);
		if (!head.startsWith(" ")) continue;
		const name = head.trim();
		if (!name.endsWith("/")) files.push([name, nl < 0 ? "" : p.slice(nl + 1)]);
	}
	return files;
}

function sassSpec(dir) {
	const base = path.join(dir, "spec");
	const vfs = new Map();
	walk(base, (full, rel) => {
		if (rel.endsWith(".hrx")) {
			const root = rel.slice(0, -4);
			for (const [name, body] of parseHrx(readFileSync(full, "utf8"))) {
				const entry = path.posix.normalize(name);
				if (path.posix.isAbsolute(entry) || entry === ".." || entry.startsWith("../"))
					continue;
				const key = path.posix.join(root, entry);
				vfs.set(key, body);
			}
		} else vfs.set(rel, readFileSync(full, "utf8"));
	});
	// options.yml 递归生效; 被标注 dart-sass 尚未实现或忽略的用例没有可信期望, 剔除
	const skipped = d => {
		const parts = d.split("/");
		for (let i = parts.length; i >= 0; i--) {
			const y = vfs.get([...parts.slice(0, i), "options.yml"].filter(Boolean).join("/"));
			if (!y) continue;
			const re = /:(todo|ignore_for):\s*\n((?:\s*-.*\n?)*)/g;
			let r;
			while ((r = re.exec(y))) if (/dart-sass/.test(r[2])) return true;
		}
		return false;
	};
	const out = [];
	for (const [p, src] of [...vfs].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
		const m = /^(.*)\/input\.(scss|sass)$/.exec(p);
		if (!m || skipped(m[1])) continue;
		const has = f => vfs.has(`${m[1]}/${f}`);
		// 只有 dart-sass 给出编译结果的才算合法; 运行期报错的用例语法可能合法, 但无法据此区分, 一并不判
		let valid;
		if (has("error-dart-sass")) valid = false;
		else if (has("output-dart-sass.css") || has("output.css")) valid = true;
		else valid = false;
		out.push({
			id: `sass-spec:${p}`,
			suite: `sass-spec-${m[2]}`,
			syntax: m[2],
			valid,
			group: p.split("/")[0],
			src,
			entry: p,
		});
	}
	const files = [...vfs].filter(
		([name]) =>
			/\.(?:scss|sass|css)$/.test(name) && !/(?:^|\/)output(?:-dart-sass)?\.css$/.test(name)
	);
	return { cases: out, files };
}

function less(dir) {
	const root = path.join(dir, "packages/test-data");
	const out = [];
	walk(root, (full, rel) => {
		if (!rel.endsWith(".less")) return;
		const seg = rel.split("/");
		const top = seg[0] === "tests-error" ? `tests-error/${seg[1]}` : seg[0];
		// less.js 无正式规范: tests-error/parse 视为语法非法, 其余(含被 @import 的辅助文件)视为合法
		out.push({
			id: `less:${rel}`,
			suite: "less",
			syntax: "less",
			valid: top !== "tests-error/parse",
			group: top,
			src: readFileSync(full, "utf8"),
			file: full,
		});
	});
	return out;
}

function cachePaths() {
	const key = createHash("sha256")
		.update(readFileSync(new URL("./suites.json", import.meta.url)))
		.update(readFileSync(fileURLToPath(import.meta.url)))
		.digest("hex")
		.slice(0, 12);
	return {
		cases: path.join(cacheRoot, "cases-" + key + ".json"),
		sass: path.join(cacheRoot, "sass-files-" + key + ".json"),
	};
}

export function loadSassFiles() {
	const file = cachePaths().sass;
	if (!existsSync(file)) return new Map();
	const entries = JSON.parse(readFileSync(file, "utf8"));
	if (
		!Array.isArray(entries) ||
		entries.some(
			pair =>
				!Array.isArray(pair) ||
				pair.length !== 2 ||
				pair.some(value => typeof value !== "string")
		)
	)
		return new Map();
	return new Map(entries);
}

export function loadCases() {
	fetchAll();
	const cache = cachePaths();
	if (existsSync(cache.cases) && existsSync(cache.sass)) {
		try {
			const cases = JSON.parse(readFileSync(cache.cases, "utf8"));
			if (
				Array.isArray(cases) &&
				cases.length &&
				cases.every(
					c =>
						c &&
						typeof c.id === "string" &&
						typeof c.src === "string" &&
						isCaseSuite(c.suite)
				) &&
				loadSassFiles().size
			) {
				for (const c of cases)
					if (c.file)
						c.file = path.join(
							suiteDir("less"),
							"packages/test-data",
							c.id.slice("less:".length)
						);
				return cases;
			}
		} catch (error) {
			if (!(error instanceof SyntaxError) && error.code !== "ENOENT") throw error;
		}
	}
	const sass = sassSpec(suiteDir("sass-spec"));
	const cases = [
		...cssParsingTests(suiteDir("css-parsing-tests")),
		...wpt(suiteDir("wpt")),
		...sass.cases,
		...less(suiteDir("less")),
	];
	const ids = new Set();
	for (const c of cases) {
		if (ids.has(c.id)) throw new Error(`用例 id 重复: ${c.id}`);
		ids.add(c.id);
	}
	const staging = mkdtempSync(path.join(cacheRoot, ".cases-"));
	try {
		const temporary = path.join(staging, "cases.json");
		const temporarySass = path.join(staging, "sass-files.json");
		writeFileSync(temporarySass, JSON.stringify(sass.files));
		writeFileSync(temporary, JSON.stringify(cases));
		renameSync(temporarySass, cache.sass);
		renameSync(temporary, cache.cases);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
	return cases;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const tally = {};
	for (const c of loadCases()) {
		const k = `${c.suite} valid=${c.valid}`;
		tally[k] = (tally[k] || 0) + 1;
	}
	console.table(tally);
}
