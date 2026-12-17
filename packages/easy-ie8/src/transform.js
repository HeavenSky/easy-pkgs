// 检查 ES5 脚本, 按源码位置改写不兼容的语法和导出, 再核验最终 ES3 文本.
import { getLineInfo, parse } from "acorn";
import { fullAncestor } from "acorn-walk";
import { analyze } from "eslint-scope";
import { rewriteExports } from "./modules.js";

const reserved = new Set(
	(
		"break case catch continue default delete do else finally for function if in instanceof new " +
		"return switch this throw try typeof var void while with null true false abstract boolean " +
		"byte char class const debugger double enum export extends final float goto implements import " +
		"int interface long native package private protected public short static super synchronized " +
		"throws transient volatile"
	).split(" ")
);

export function isReserved(name) {
	return reserved.has(name);
}

function parseScript(source, filename, version, options = {}) {
	try {
		return parse(source, { ecmaVersion: version, ...options });
	} catch (cause) {
		const loc = cause.loc ? ":" + cause.loc.line + ":" + (cause.loc.column + 1) : "";
		const reason = version === 5 ? "需要已转成 ES5 的脚本" : "输出未通过 ES3 检查";
		throw new SyntaxError(
			filename + loc + ": " + reason + ": " + cause.message.replace(/ \(\d+:\d+\)$/, ""),
			{ cause }
		);
	}
}

function applyEdits(source, edits) {
	if (!edits.length) return source;
	edits.sort((a, b) => a.start - b.start);
	const parts = [];
	let end = 0;
	for (const edit of edits) {
		if (edit.start < end) throw new Error("转换范围重叠, 已停止输出");
		parts.push(source.slice(end, edit.start), edit.text);
		end = edit.end;
	}
	parts.push(source.slice(end));
	return parts.join("");
}

// 只改局部绑定及其引用. 全局名字是脚本对外契约, 不能靠改名让检查通过.
function renameLocals(scopes, used, edit, fail) {
	const names = new Map();
	for (const scope of scopes) {
		for (const variable of scope.variables) {
			if (!isReserved(variable.name)) continue;
			const first = variable.identifiers[0];
			if (!first || scope.type === "global" || scope.dynamic || variable.tainted) {
				fail(first || scope.block, "不能安全重命名 ES3 保留字 " + variable.name);
			}
			let name = "_ie8_" + variable.name;
			while (used.has(name)) name += "_";
			used.add(name);
			const ids = new Set([
				...variable.identifiers,
				...variable.references.map(r => r.identifier),
			]);
			for (const id of ids) {
				names.set(id, name);
				edit(id.start, id.end, name);
			}
		}
	}
	return id => names.get(id) ?? id.name;
}

export function transform(
	source,
	{ filename = "<input>", moduleMarker = false, snapshot = false, onWarning } = {}
) {
	if (typeof source !== "string") throw new TypeError("输入必须是 JS 字符串");
	if (typeof moduleMarker !== "boolean" || typeof snapshot !== "boolean") {
		throw new TypeError("moduleMarker 和 snapshot 必须是布尔值");
	}
	const comments = [],
		commas = [],
		dots = new Map(),
		used = new Set();
	let dot;
	const ast = parseScript(source, filename, 5, {
		ranges: true,
		onComment: comments,
		onTrailingComma: pos => commas.push(pos),
		onToken(token) {
			if (token.type.label === "name") {
				used.add(token.value);
				if (dot !== undefined && isReserved(token.value)) dots.set(token.start, dot);
			}
			dot = token.type.label === "." ? token.start : undefined;
		},
	});
	function fail(node, message) {
		const pos = getLineInfo(source, node.start);
		throw new SyntaxError(filename + ":" + pos.line + ":" + (pos.column + 1) + ": " + message);
	}

	const edits = [];
	const edit = (start, end, text) => edits.push({ start, end, text });
	const calls = [],
		writes = [],
		assignments = new Set();
	fullAncestor(ast, (node, _, parents) => {
		if (node.type === "MemberExpression" && !node.computed && isReserved(node.property.name)) {
			const key = node.property;
			const pos = dots.get(key.start);
			if (pos === undefined) fail(key, "无法定位属性访问符");
			edit(pos, pos + 1, "[");
			edit(key.start, key.end, JSON.stringify(key.name) + "]");
		} else if (node.type === "Property") {
			if (node.kind !== "init") fail(node, "IE8 不支持对象字面量中的 getter/setter");
			const key = node.key;
			if (key.type === "Identifier" && isReserved(key.name)) {
				edit(key.start, key.end, JSON.stringify(key.name));
			}
		} else if (node.type === "ArrayExpression" && node.elements.at(-1) === null) {
			fail(node, "数组末尾有空位, 删除逗号会改变长度, 请先明确数组内容");
		} else if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression") {
			writes.push(node.left);
		} else if (
			node.type === "AssignmentExpression" &&
			node.operator === "=" &&
			parents.at(-2).type === "ExpressionStatement" &&
			(parents.at(-3).type === "Program" ||
				(parents.at(-4)?.body === parents.at(-3) &&
					parents.at(-4).type.startsWith("Function")))
		) {
			assignments.add(node.left);
		} else if (node.type === "CallExpression") {
			const parent = parents.at(-2);
			const unused =
				parent.type === "ExpressionStatement" ||
				(parent.type === "SequenceExpression" &&
					(parent.expressions.at(-1) !== node ||
						parents.at(-3).type === "ExpressionStatement"));
			calls.push({ node, unused });
		}
	});
	for (const pos of commas) edit(pos, pos + 1, "");

	const scopes = analyze(ast, { ecmaVersion: 5, sourceType: "script" }).scopes;
	const nameOf = renameLocals(scopes, used, edit, fail);
	const replacements = rewriteExports(calls, scopes, {
		moduleMarker,
		snapshot,
		onWarning,
		fail,
		source,
		comments,
		writes,
		assignments,
		nameOf,
	});
	// 整条导出替换已使用括号键, 不再应用其内部原属性和尾逗号的编辑.
	let i = 0;
	const kept = edits
		.sort((a, b) => a.start - b.start)
		.filter(e => {
			while (i < replacements.length && replacements[i].end <= e.start) i++;
			return !replacements[i] || e.start < replacements[i].start;
		});
	const output = applyEdits(source, kept.concat(replacements));
	parseScript(output, filename, 3, { allowReserved: "never" });
	return output;
}
