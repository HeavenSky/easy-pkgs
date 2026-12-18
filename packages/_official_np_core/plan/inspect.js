// 从已有锁和实际安装目录构造只读依赖边, 不用 v1 锁猜测物理提升位置.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const semver = require("semver");
const project = require("../spec/project");
// 物理路径和锁键仅供图遍历, 不能出现在 JSON 或终端报告里.
const from = Symbol("from");
const to = Symbol("to");
const npa = require("../spec/npa");

const validName = name =>
	typeof name === "string" && /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name);
exports.validName = validName;

function read(file) {
	try {
		const stat = fs.lstatSync(file);
		if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error();
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (err) {
		if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
	}
}

function locate(root, parent, name) {
	if (!parent) return {};
	for (
		let dir = parent;
		dir === root || dir.startsWith(root + path.sep);
		dir = path.dirname(dir)
	) {
		const file = path.join(dir, "node_modules", name, "package.json");
		if (!fs.existsSync(file)) continue;
		const real = fs.realpathSync(file);
		if (!real.startsWith(root + path.sep)) return {};
		return { dir: path.dirname(real), pkg: read(real) };
	}
	return {};
}

function request(name, raw) {
	if (typeof raw !== "string" || raw.startsWith("workspace:")) return { name, type: "workspace" };
	const parsed = npa(name + "@" + raw);
	return parsed.subSpec || parsed;
}

exports.inspect = async ({ root, roots, settings, lock, fields, targets, frozen, warnings }) => {
	const exists = await lock.exists(root);
	if (frozen && !exists) throw new Error("missing lock");
	const tree = exists ? await lock.read(root) : {};
	const items = [];
	const queue = [];
	const visited = new Set();
	for (const dir of roots) {
		const real = fs.realpathSync(dir);
		if (real !== root && !real.startsWith(root + path.sep))
			throw new Error("Workspace outside project");
		const pkg = project.expand(read(path.join(real, "package.json")), settings, fields);
		if (targets.length) project.targets(targets, pkg, fields);
		queue.push({ pkg, dir, owner: path.relative(root, dir) || ".", direct: true });
		if (pkg.overrides || pkg.resolutions)
			warnings.push("Override rules require install-time resolution.");
	}
	for (const node of queue) {
		const { pkg, dir, owner, direct } = node;
		const seen = new Set();
		for (const field of direct
			? fields
			: ["optionalDependencies", "dependencies", "peerDependencies"]) {
			const deps = pkg[field] || {};
			for (const name of Object.keys(deps).sort()) {
				if (
					!validName(name) ||
					seen.has(name) ||
					(direct && targets.length && !targets.includes(name))
				)
					continue;
				seen.add(name);
				const spec = request(name, deps[name]);
				const key = spec.registry ? lock.keyOf(name, deps[name]) : null;
				const locked = key && tree[key];
				const actual = locate(root, dir, name);
				const installed = semver.valid(actual.pkg?.version);
				const pinned = semver.valid(locked?.version);
				const selected = direct && targets.includes(name);
				const peer = field === "peerDependencies";
				const matches =
					spec.registry &&
					actual.pkg?.name === spec.name &&
					(spec.type === "tag"
						? !!pinned
						: semver.satisfies(installed || "", spec.fetchSpec));
				const action = selected
					? "update"
					: !spec.registry
						? "not-evaluated"
						: !pinned
							? "needs-resolution"
							: !installed
								? "materialize"
								: matches && installed === pinned
									? "reuse-candidate"
									: "reconcile";
				if (frozen && spec.registry && !pinned && !peer && field !== "optionalDependencies")
					throw new Error("missing lock entry");
				const scripts = actual.pkg?.scripts || {};
				const id = actual.dir || key;
				items.push({
					[from]: node.id,
					[to]: id,
					parent: owner,
					name,
					field,
					type: spec.type,
					installed,
					locked: pinned,
					requested:
						spec.registry && spec.type !== "tag"
							? semver.validRange(spec.fetchSpec)
							: null,
					action,
					hasInstallScript: actual.pkg
						? ["preinstall", "install", "postinstall"].some(
								k => typeof scripts[k] === "string"
							)
						: null,
				});
				const child = actual.pkg || locked;
				if (!child || !id || visited.has(id)) continue;
				visited.add(id);
				if (visited.size > 20000) throw new Error("graph exceeds limit");
				queue.push({
					id,
					pkg: child,
					dir: actual.dir,
					owner: name + "@" + (installed || pinned || "?"),
					direct: false,
				});
			}
		}
	}
	return items;
};

exports.why = (items, target) => {
	const incoming = new Map();
	const result = new Set();
	for (const item of items) {
		if (item.name === target) result.add(item);
		if (!item[to]) continue;
		if (!incoming.has(item[to])) incoming.set(item[to], []);
		incoming.get(item[to]).push(item);
	}
	// 同名甚至同版本的实例也可能处在不同的 peer/override 环境.
	for (const edge of result) {
		for (const parent of incoming.get(edge[from]) || []) result.add(parent);
	}
	return [...result];
};

exports.migration = (root, settings) => {
	const rows = [];
	for (const file of ["npm-shrinkwrap.json", "package-lock.json"]) {
		const data = read(path.join(root, file));
		if (!data) continue;
		const entries = Object.entries(data.packages || {}).filter(([key]) => key);
		const count = predicate => entries.filter(([key, item]) => predicate(key, item)).length;
		rows.push({
			file,
			lockfileVersion: Number(data.lockfileVersion),
			entries: entries.length,
			nested: count(key => key.includes("/node_modules/")),
			missingIntegrity: count((key, item) => !item.link && !item.integrity),
			links: count((key, item) => !!item.link),
			optional: count((key, item) => !!item.optional),
			platform: count((key, item) => !!(item.os || item.cpu)),
			peer: count((key, item) => !!item.peerDependencies),
			workspaces: !!data.packages?.[""]?.workspaces,
			import: [2, 3].includes(data.lockfileVersion)
				? "explicit only; optional dependencies excluded"
				: "unsupported",
		});
	}
	const known = [
		"packages",
		"overrides",
		"catalog",
		"catalogs",
		"allowBuilds",
		"onlyBuiltDependencies",
		"ignoredBuiltDependencies",
		"neverBuiltDependencies",
	];
	for (const key of known) {
		if (settings[key] !== undefined)
			rows.push({ pnpm: key, entries: Object.keys(settings[key] || {}).length });
	}
	const unknown = Object.keys(settings).filter(key => !known.includes(key));
	if (unknown.length)
		rows.push({ pnpm: "other settings", count: unknown.length, action: "review manually" });
	return rows;
};
