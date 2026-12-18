// 只对可识别的模块导出改写描述符, 不给全局 Object 安装替代实现.
"use strict";
const { getLineInfo } = require("acorn");
const { analyzeCalls, keyOf } = require("./bindings.js");

function descriptor(node) {
	if (node?.type !== "ObjectExpression") return null;
	const fields = new Map();
	for (const p of node.properties) {
		const name = p.key.type === "Identifier" ? p.key.name : p.key.value;
		if (p.kind !== "init" || fields.has(name)) return null;
		fields.set(name, p.value);
	}
	return fields;
}

function isTrue(node) {
	return node?.value === true || (node?.operator === "!" && node.argument.value === 0);
}

function staticRead(fn) {
	if (fn?.type !== "FunctionExpression" || fn.params.length || fn.body.body.length !== 1) return;
	const statement = fn.body.body[0];
	if (statement.type !== "ReturnStatement") return;
	const expr = statement.argument;
	const key = keyOf(expr);
	if (
		typeof key !== "string" ||
		expr.object.type !== "Identifier" ||
		expr.object.name === "arguments" ||
		expr.object.name === fn.id?.name
	)
		return;
	return expr;
}

function quote(key) {
	return JSON.stringify(key)
		.replace(/</g, "\\u003c")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

function rewriteExports(
	calls,
	scopes,
	{ source, comments, writes, assignments, nameOf, moduleMarker, snapshot, onWarning, fail }
) {
	const { descriptors, role } = analyzeCalls(scopes, calls, writes, assignments);
	const replacements = [];
	let commentIndex = 0;
	for (const { node, method, unused, args, ref, receiver } of descriptors) {
		for (let scope = ref?.from; scope && scope.type !== "global"; scope = scope.upper) {
			if (scope.dynamic) fail(node, "动态作用域中无法判断 Object 和导出对象的来源");
		}
		const [target, name, desc] = args || [];
		const marker = name?.value === "__esModule";
		const fields = descriptor(desc);
		const getter = fields?.get("get");
		const kind = role(target);
		if (kind === "mixed") fail(node, "导出对象被重新赋值或与非模块对象混用");
		if (kind !== "exports") {
			if (marker && kind !== "other") fail(node, "无法确认 __esModule 的目标是模块导出对象");
			if (onWarning) {
				const pos = getLineInfo(source, node.start);
				onWarning({
					line: pos.line,
					column: pos.column + 1,
					message: "保留非模块或未识别的 Object." + method,
				});
			}
			continue;
		}
		if (
			method !== "defineProperty" ||
			args.length !== 3 ||
			!fields ||
			typeof name?.value !== "string" ||
			name.value === "__proto__"
		) {
			fail(node, "无法安全转换动态导出或属性描述符");
		}
		if (!unused) {
			fail(node, "导出调用的返回值可能被使用, 不能直接替换成赋值");
		}
		if (receiver && receiver.type !== "Literal" && receiver.type !== "Identifier") {
			fail(node, "不能丢弃 call/apply 接收者的求值副作用");
		}
		const read = staticRead(getter);
		let value;
		if (marker && fields.size === 1 && isTrue(fields.get("value"))) {
			if (!moduleMarker)
				fail(node, "__esModule 赋值会使标记可枚举, 确认后使用 --module-marker");
			value = "true";
		} else if (!marker && fields.size === 2 && isTrue(fields.get("enumerable")) && read) {
			if (!snapshot) fail(node, "重新导出将不再实时更新, 确认可取快照后使用 --snapshot");
			if (role(read.object) === "exports" && keyOf(read) === name.value) {
				fail(node, "不能将自引用的导出取快照");
			}
			value = nameOf(read.object) + "[" + quote(keyOf(read)) + "]";
		} else {
			fail(node, "仅支持简单 __esModule 标记和单条静态属性读取的重新导出");
		}
		let prefix = "";
		while (commentIndex < comments.length && comments[commentIndex].start < node.end) {
			const c = comments[commentIndex++];
			if (c.start >= node.start)
				prefix += source.slice(c.start, c.end) + (c.type === "Line" ? "\n" : "");
		}
		const obj =
			target.type === "Identifier" ? nameOf(target) : nameOf(target.object) + ".exports";
		const text = prefix + obj + "[" + quote(name.value) + "] = " + value;
		replacements.push({ start: node.start, end: node.end, text });
	}
	return replacements;
}

module.exports = { rewriteExports };
