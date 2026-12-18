// 按绑定和可见调用点追踪属性定义方法与模块对象, 不以短变量名作为导出证据.
"use strict";
function keyOf(node) {
	if (node?.type !== "MemberExpression") return undefined;
	return node.computed ? node.property.value : node.property.name;
}

function analyzeCalls(scopes, calls, writes, assignments) {
	const references = new Map();
	for (const scope of scopes) {
		for (const ref of scope.references) references.set(ref.identifier, ref);
	}

	function binding(id) {
		if (id?.type !== "Identifier") return;
		return references.get(id)?.resolved || scopes[0].set.get(id.name);
	}

	// eslint-scope 7 把全局 var 的读写留在 through, 忽略它们会把已被覆盖的别名当成常量.
	const globals = new Map();
	for (const ref of scopes[0].through) {
		const variable = scopes[0].set.get(ref.identifier.name);
		if (!variable) continue;
		if (!globals.has(variable)) globals.set(variable, []);
		globals.get(variable).push(ref);
	}

	// var d; d = Object.defineProperty; 只接受同一作用域内、所有读取之前的唯一直接赋值.
	const initializers = new Map(),
		mutable = new Set();
	for (const scope of scopes) {
		for (const v of scope.variables) {
			if (v.defs.length !== 1) {
				mutable.add(v);
				continue;
			}
			const def = v.defs[0];
			const refs = globals.get(v) || v.references;
			const changes = refs.filter(r => r.isWrite() && !r.init);
			if (!changes.length) {
				if (def.type === "Variable") initializers.set(v, def.node.init);
				continue;
			}
			const first = changes[0];
			if (
				def.type === "Variable" &&
				!def.node.init &&
				changes.length === 1 &&
				assignments.has(first.identifier) &&
				first.writeExpr &&
				refs.every(
					r =>
						r.from === scope &&
						(r === first || r.identifier.start >= first.writeExpr.end)
				)
			) {
				initializers.set(v, first.writeExpr);
			} else {
				mutable.add(v);
			}
		}
	}

	// 仅跟随有唯一初值且未被改写的别名. 先标记未解析, 避免环形别名递归.
	const origins = new Map();
	function origin(node) {
		const variable = binding(node);
		if (!variable) return node;
		if (origins.has(variable)) return origins.get(variable);
		origins.set(variable, undefined);
		if (mutable.has(variable)) return;
		const def = variable.defs[0];
		const value =
			def.type === "Variable"
				? origin(initializers.get(variable))
				: def.type === "FunctionName"
					? def.node
					: node;
		origins.set(variable, value);
		return value;
	}

	const applications = new Map(),
		descriptors = [],
		candidates = [];
	for (const { node, unused } of calls) {
		let callee = node.callee,
			args = node.arguments;
		const kind = keyOf(callee);
		if (kind === "call" || kind === "apply") {
			callee = callee.object;
			args = kind === "call" ? args.slice(1) : args[1]?.elements;
		}
		const fn = origin(callee);
		if (!fn) continue;
		if (fn.type === "FunctionExpression" || fn.type === "FunctionDeclaration") {
			if (!applications.has(fn)) applications.set(fn, []);
			applications.get(fn).push(args);
			continue;
		}
		if (fn.type === "MemberExpression" || binding(fn)?.defs[0]?.type === "Parameter") {
			candidates.push({ node, unused, args, callee, fn });
		}
	}

	function descriptorMethod(fn) {
		const method = keyOf(fn);
		if (method !== "defineProperty" && method !== "defineProperties") return;
		const obj = origin(fn.object);
		if (obj?.name === "Object" && !binding(obj)) return method;
	}

	for (const { node, unused, args, callee, fn } of candidates) {
		let method = descriptorMethod(fn);
		const def = binding(fn)?.defs[0];
		if (!method && def?.type === "Parameter") {
			const sites = applications.get(def.node);
			if (!sites) continue;
			const methods = new Set(sites.map(args => descriptorMethod(origin(args?.[def.index]))));
			if (methods.size === 1) method = methods.values().next().value;
		}
		if (!method) continue;
		const ref = references.get(callee.type === "Identifier" ? callee : callee.object);
		const receiver = callee === node.callee ? undefined : node.arguments[0];
		descriptors.push({ node, method, args, unused, ref, receiver });
	}

	// 压缩 UMD 的工厂可能是作为回调传入的, 此时结合模块标记与同一形参的写入判断.
	const assigned = new Set(),
		marked = new Set();
	for (const member of writes) {
		const v = binding(origin(member.object));
		if (v?.defs[0]?.type !== "Parameter") continue;
		assigned.add(v);
		if (keyOf(member) === "__esModule") marked.add(v);
	}
	for (const { args } of descriptors) {
		if (args?.[1]?.value !== "__esModule") continue;
		const v = binding(origin(args[0]));
		if (assigned.has(v)) marked.add(v);
	}

	const roles = new Map();
	function role(node) {
		if (!node) return "unknown";
		if (node.type === "ObjectExpression") {
			return node.properties.some(
				p =>
					(p.key.name ?? p.key.value) === "exports" && p.value.type === "ObjectExpression"
			)
				? "module"
				: "plain";
		}
		if (node.type === "MemberExpression") {
			if (keyOf(node) === "exports" && node.object.type === "Identifier") {
				const owner = role(node.object);
				if (owner === "module") return "exports";
				if (owner === "mixed") return "mixed";
			}
			return "other";
		}
		if (node.type !== "Identifier") return "other";
		const v = binding(node);
		const conventional =
			node.name === "exports" || node.name === "module" ? node.name : "unknown";
		if (!v) return conventional;
		if (roles.has(v)) return roles.get(v);
		roles.set(v, "unknown");
		const def = v.defs[0];
		let result = "unknown";
		if (mutable.has(v)) {
			result =
				conventional === "exports" || marked.has(v) || role(def?.node.init) === "exports"
					? "mixed"
					: "other";
		} else if (def.type === "Variable") {
			result = role(initializers.get(v));
			if (result === "plain" && conventional !== "unknown") result = conventional;
		} else if (def.type === "Parameter") {
			const sites = applications.get(def.node);
			if (!sites) {
				result = marked.has(v) ? "exports" : conventional;
			} else {
				const inputs = new Set(
					sites.map(args => {
						const arg = args?.[def.index];
						const actual = role(arg);
						// 常见的压缩模块调用是 factory(m, m.exports, require), 不能只看属性名.
						if (
							def.index === 1 &&
							keyOf(arg) === "exports" &&
							arg.object.type === "Identifier" &&
							args[0]?.type === "Identifier" &&
							args[0].name === arg.object.name &&
							role(arg.object) === "unknown"
						)
							return "exports";
						return actual;
					})
				);
				if (
					inputs.size > 1 &&
					(inputs.has("exports") || inputs.has("module") || inputs.has("mixed"))
				) {
					result = "mixed";
				} else if (inputs.size === 1) {
					result = inputs.values().next().value;
					if (result === "plain") result = marked.has(v) ? "exports" : conventional;
				}
			}
		}
		roles.set(v, result);
		return result;
	}

	return { descriptors, role };
}

module.exports = { analyzeCalls, keyOf };
