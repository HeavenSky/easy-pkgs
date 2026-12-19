// 根与成员共享的声明转换和局部选择. 从不修改磁盘上的声明.
"use strict";

const path = require("node:path");
const fs = require("node:fs");
const npa = require("./npa");
const { assertDeclaration } = require("../lock/lock_url");
const { targetOptions } = require("../cli/options");

const owns = (obj, key) => obj && Object.prototype.hasOwnProperty.call(obj, key);

function invalid(message) {
	throw Object.assign(new Error(message), { userError: true });
}

exports.fields = ["optionalDependencies", "dependencies", "devDependencies", "peerDependencies"];

exports.dependencyPlan = (argv, { parseDepTypes, fieldOf }) => {
	const defaults = ["prod", "dev", "optional"];
	const only = parseDepTypes(argv.only, "--only");
	if (argv.prod) only.push("prod");
	const include = parseDepTypes(argv.include, "--include");
	const omit = parseDepTypes([].concat(argv.omit ?? [], argv.exclude ?? []), "--omit");
	// 只在没有 --only 时生效: --production 与 NODE_ENV=production 省略 dev, --omit=optional / peer 作用到整棵依赖树
	if (only.length === 0 && (argv.production || process.env.NODE_ENV === "production"))
		omit.push("dev");
	// 同时出现在 --include 与 --omit 中的类型照常安装
	const omitted = new Set(omit.filter(type => !include.includes(type)));
	const installTypes = [...new Set([...(only.length ? only : defaults), ...include])].filter(
		type => !omitted.has(type)
	);
	const rootFields = installTypes.map(fieldOf);
	const omitTreeOptional = only.length === 0 && omitted.has("optional");
	const omitPeers = only.length === 0 && omitted.has("peer");
	return { only, include, omit, omitted, installTypes, rootFields, omitTreeOptional, omitPeers };
};

exports.orderedFields = rootFields => {
	const priority = ["optionalDependencies", "dependencies", "peerDependencies"];
	return [
		...priority.filter(field => rootFields.includes(field)),
		...rootFields.filter(field => !priority.includes(field) && field !== "devDependencies"),
		...(rootFields.includes("devDependencies") ? ["devDependencies"] : []),
	];
};

exports.expand = (pkg, settings = {}, fields = []) => {
	// 全局安装把 rootFields 设为 null, 不能套用调用目录的 catalog.
	if (fields === null) return pkg;
	let result = pkg;
	for (const field of new Set([...exports.fields, ...fields])) {
		const deps = pkg[field];
		for (const name of Object.keys(deps || {})) {
			const raw = deps[name];
			if (typeof raw !== "string" || !raw.startsWith("catalog:")) continue;
			const label = raw.slice(8);
			const catalog = label
				? owns(settings.catalogs, label) && settings.catalogs[label]
				: settings.catalog;
			const spec = owns(catalog, name) && catalog[name];
			if (typeof spec !== "string" || !spec.trim() || spec.startsWith("catalog:")) {
				invalid(`Missing or recursive catalog entry for ${field}.${name} (${raw})`);
			}
			assertDeclaration(spec);
			if (!npa(name + "@" + spec).registry)
				invalid(`Expected a registry range or tag for ${field}.${name} in catalog`);
			if (result === pkg) result = { ...pkg };
			if (result[field] === deps) result[field] = { ...deps };
			result[field][name] = spec;
		}
	}
	return result;
};

exports.members = (root, map, selectors) => {
	const matched = new Set();
	for (const selector of selectors) {
		if (!/^(?:@?[\w.*-]+\/)*[\w.*-]+$/.test(selector) || selector.split("/").includes("..")) {
			invalid("Use --workspace=<name or simple * pattern>");
		}
		const pattern = new RegExp(
			"^" + selector.replace(/\./g, "\\.").replace(/\*/g, "[^/]*") + "$"
		);
		let found = false;
		for (const [name, info] of map) {
			const relative = path.relative(root, info.root).split(path.sep).join("/");
			if (!pattern.test(name) && !pattern.test(relative)) continue;
			if (!fs.realpathSync(info.root).startsWith(fs.realpathSync(root) + path.sep)) {
				invalid("Workspace must be inside the project");
			}
			matched.add(name);
			found = true;
		}
		if (!found) invalid(`No workspaces found: --workspace=${selector}`);
	}
	return [...map.keys()].filter(name => matched.has(name));
};

// 先从声明中取出真实范围, 再交给原有的局部安装路径, 不调用全量 update 的清理逻辑.
exports.targets = (names, pkg, fields, workspaceMap) => {
	const result = [];
	for (const name of new Set(names)) {
		if (!/^(?:@[\w.-]+\/)?[a-z0-9][a-z0-9._-]*$/i.test(name))
			invalid("Use --package=<dependency name>");
		const specs = new Set(
			fields.filter(field => owns(pkg[field], name)).map(field => pkg[field][name])
		);
		if (specs.size !== 1) invalid(`Expected one direct dependency declaration for ${name}`);
		const [version] = specs;
		const arg = npa(name + "@" + version);
		if (!arg.registry || arg.type === "alias" || workspaceMap?.has(name)) {
			invalid(`--package requires a direct registry dependency: ${name}`);
		}
		result.push({ name, version, type: arg.type, arg });
	}
	return result;
};

// 在 update 可能移走 node_modules 之前识别新选项, 不截获 -- 后的字面包名.
exports.selection = (command, args, workspaces) => {
	const targets = [];
	const selectors = [];
	const rest = [];
	let parsing = true;
	for (const arg of args) {
		if (arg === "--") parsing = false;
		if (parsing && /^--(?:no-)?workspace(?:=|$)/.test(arg)) {
			if (!workspaces)
				invalid(
					"Use np-x install --workspace=<name> in a clean workspace layout; npd-x only installs the root"
				);
			if (arg === "--workspace")
				invalid(
					"Standalone --workspace has been removed; use np-x install --workspace=<name>"
				);
			if (command !== "install" || !arg.startsWith("--workspace="))
				invalid("Use np-x install --workspace=<name>");
			selectors.push(arg.slice(12));
		} else if (parsing && command === "update" && /^--(?:no-)?package(?:=|$)/.test(arg)) {
			if (!arg.startsWith("--package=")) invalid("Use update --package=<dependency name>");
			targets.push(arg.slice(10));
		} else rest.push(arg);
	}
	if (
		targets.length &&
		rest.some(
			arg =>
				!targetOptions.some(option =>
					option.endsWith("=")
						? arg.startsWith(option) && /^[^\s]+$/.test(arg.slice(option.length))
						: arg === option
				)
		)
	) {
		invalid(
			"Do not combine --package with package arguments, clean-only or full-install options"
		);
	}
	return { targets, selectors, rest };
};

exports.workspaceLinks = (selected, map) => {
	const names = new Set(selected);
	for (const name of names) {
		const pkg = map.get(name).package;
		for (const field of exports.fields) {
			for (const dep of Object.keys(pkg[field] || {})) {
				if (map.has(dep)) names.add(dep);
			}
		}
	}
	return names;
};
