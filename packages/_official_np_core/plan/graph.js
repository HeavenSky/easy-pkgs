// 从已落地的链接记录每个项目的实际依赖边, 不把同名 peer 实例或别名合并.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { validName } = require("./inspect");
const state = require("../store/state");

function real(dir) {
	try {
		return fs.realpathSync.native(dir);
	} catch (error) {
		if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
	}
}

function manifest(dir) {
	const file = path.join(dir, "package.json");
	if (!fs.existsSync(file)) return {};
	const stat = fs.lstatSync(file);
	if (!stat?.isFile() || stat.size > 32 * 1024 * 1024) return {};
	return JSON.parse(fs.readFileSync(file, "utf8"));
}

const relative = (root, dir) => path.relative(root, dir).split(path.sep).join("/") || ".";

// 同一实体既可能是直接依赖又可能是传递依赖. 仅删除已回收的实例无法同步声明变化.
function refresh(store, root, workspacesMap) {
	if (!fs.existsSync(path.join(store, "state.db"))) return;
	const projects = [root, ...Array.from(workspacesMap?.values() || [], member => member.root)];
	for (const dir of projects) {
		saveGraph(
			store,
			{
				root: dir,
				workspaceRoot: root,
				workspacesMap,
				storeDir: path.join(dir, "node_modules"),
			},
			[]
		);
	}
}

function saveGraph(store, options, pkgs, policy, branches) {
	if (!fs.existsSync(store)) return;
	const base = real(options.workspaceRoot || options.root);
	const root = real(options.root);
	const physical = real(store);
	if (!base || !root || !physical) return;
	const project = relative(base, root);
	const order = new Map([[root, { id: ".", pkg: manifest(root) }]]);
	const members = new Map();
	for (const member of options.workspacesMap?.values() || []) {
		const dir = real(member.root);
		if (dir && dir.startsWith(base + path.sep))
			members.set(dir, "workspace:" + relative(base, dir));
	}
	const edges = [];
	const fields = ["dependencies", "optionalDependencies", "peerDependencies"];
	const extra = new Set(
		pkgs.map(pkg => pkg.alias || pkg.name || options.remoteNames[pkg.version])
	);
	for (const [dir, { id, pkg }] of order) {
		const direct = dir === root || members.has(dir);
		const types = direct
			? Object.keys(pkg).filter(
					key => key === "dependencies" || /^[a-z]\w*Dependencies$/.test(key)
				)
			: fields;
		const deps = [];
		for (const field of types) {
			if (!pkg[field] || typeof pkg[field] !== "object" || Array.isArray(pkg[field]))
				continue;
			for (const name of Object.keys(pkg[field] || {})) {
				if (dir === root) extra.delete(name);
				deps.push([name, field]);
			}
		}
		if (dir === root) for (const name of extra) deps.push([name, "request"]);
		for (const [name, field] of deps) {
			if (!validName(name)) continue;
			let target;
			for (let parent = dir; ; parent = path.dirname(parent)) {
				const modules =
					parent === root ? options.storeDir : path.join(parent, "node_modules");
				target = real(path.join(modules, name));
				if (
					target ||
					parent === base ||
					(parent === physical && !parent.startsWith(base + path.sep)) ||
					path.dirname(parent) === parent
				)
					break;
			}
			if (!target) continue;
			if (!order.has(target)) {
				const key =
					members.get(target) ||
					(target.startsWith(physical + path.sep) && relative(physical, target));
				if (!key) continue;
				order.set(target, { id: key, pkg: manifest(target) });
			}
			const child = order.get(target);
			edges.push([
				id,
				name,
				field,
				child.id,
				typeof child.pkg.version === "string" ? child.pkg.version : null,
			]);
		}
	}
	state.save(store, project, edges, policy, branches);
}

module.exports = saveGraph;
module.exports.refresh = refresh;
