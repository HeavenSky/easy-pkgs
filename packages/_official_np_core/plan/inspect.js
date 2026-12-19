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
const raw = require("../store/raw");
const digest = require("../registry/digest");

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
		const placement = dir === parent ? "local" : dir === root ? "root" : "ancestor";
		return { dir: path.dirname(real), pkg: read(real), placement };
	}
	return {};
}

function request(name, raw) {
	if (typeof raw !== "string" || raw.startsWith("workspace:")) return { name, type: "workspace" };
	const parsed = npa(name + "@" + raw);
	return parsed.subSpec || parsed;
}

function archiveEvidence(cache, name, version, dist) {
	if (!cache || !validName(name) || !semver.valid(version) || !dist) return "unknown";
	const expected = digest(dist);
	if (
		!["sha256", "sha384", "sha512"].includes(expected.algorithm) ||
		!expected.digest ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(expected.digest)
	)
		return "unknown";
	const parts = ["np-tgz", ...name.split("/"), version + "-" + raw.cacheKey(dist) + ".tgz"];
	let current = path.resolve(cache);
	try {
		if (!fs.lstatSync(current).isDirectory()) return "unknown";
		for (let i = 0; i < parts.length; i++) {
			current = path.join(current, parts[i]);
			const stat = fs.lstatSync(current);
			if (
				stat.isSymbolicLink() ||
				(i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())
			)
				return "unknown";
		}
		return "candidate-unverified";
	} catch (err) {
		return err.code === "ENOENT" || err.code === "ENOTDIR" ? "missing" : "unknown";
	}
}

exports.inspect = async ({
	root,
	roots,
	settings,
	lock,
	fields,
	targets,
	frozen,
	lockEnabled,
	members,
	resolution,
	selection,
	flat,
	ignoreScripts,
	approval,
	cache,
	offline,
	refreshCache,
	noCache,
	importFile,
	importer,
	warnings,
}) => {
	let tree = {};
	let resolvePath;
	let foreignLock = false;
	if (importFile) {
		const data = read(path.resolve(importFile));
		if (flat) resolvePath = importer.createResolver(data);
		else {
			let conflicts = 0;
			tree = importer.lockfileConverter(data, {
				ignoreOptionalDependencies: true,
				onConflict() {
					conflicts++;
				},
			});
			if (conflicts)
				warnings.push(
					conflicts + " conflicting npm lock entries; the first version is retained."
				);
		}
	} else if (lockEnabled && (await lock.exists(root))) tree = await lock.read(root);
	else if (frozen) throw new Error("missing lock");
	else if (selection && lockEnabled) foreignLock = (await lock.foreignLockfiles(root)).length > 0;
	const items = [];
	const queue = [];
	const visited = new Set();
	const overrides = project.expand(read(path.join(root, "package.json")), settings, fields);
	const transitive = ["optionalDependencies", "dependencies", "peerDependencies"].filter(
		field =>
			!(field === "optionalDependencies" && selection.omitTreeOptional) &&
			!(field === "peerDependencies" && selection.omitPeers)
	);
	for (const dir of roots) {
		const real = fs.realpathSync(dir);
		if (real !== root && !real.startsWith(root + path.sep))
			throw new Error("Workspace outside project");
		const pkg =
			real === root
				? overrides
				: project.expand(read(path.join(real, "package.json")), settings, fields);
		if (targets.length) project.targets(targets, pkg, fields, members);
		const resolve =
			pkg.resolutions || overrides.overrides
				? resolution(pkg, { pendingMessages: [] }, overrides)
				: null;
		queue.push({
			pkg,
			dir,
			owner: path.relative(root, dir) || ".",
			direct: true,
			resolve,
			ancestors: [],
		});
	}
	for (const node of queue) {
		const { pkg, dir, owner, direct, resolve, ancestors } = node;
		const seen = new Set();
		for (const field of direct ? fields : transitive) {
			const deps = pkg[field] || {};
			for (const name of Object.keys(deps).sort()) {
				if (
					!validName(name) ||
					seen.has(name) ||
					(field === "dependencies" &&
						(direct
							? flat && selection.omitted?.has("optional")
							: selection.omitTreeOptional) &&
						Object.prototype.hasOwnProperty.call(
							pkg.optionalDependencies || {},
							name
						)) ||
					(direct && targets.length && !targets.includes(name))
				)
					continue;
				seen.add(name);
				const declared = request(name, deps[name]);
				const choice =
					declared.registry && resolve
						? resolve(
								{ name: declared.name, version: declared.fetchSpec },
								ancestors,
								undefined,
								false
							)
						: {};
				const spec = choice.overridden ? request(choice.name, choice.version) : declared;
				const key = spec.registry ? lock.keyOf(spec.name, spec.fetchSpec) : null;
				const imported =
					resolvePath && key && field !== "peerDependencies"
						? resolvePath(node.lockPath || "", name, spec)
						: null;
				const locked = imported?.manifest || (key && tree[key]);
				const actual = locate(root, dir, name);
				const installed = semver.valid(actual.pkg?.version);
				const pinned = semver.valid(locked?.version);
				const selected = direct && targets.includes(name);
				const peer = field === "peerDependencies";
				const reason = choice.overridden
					? "override"
					: peer
						? "peer"
						: selected
							? "targeted-update"
							: pinned
								? "lock"
								: spec.type;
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
				if (
					(frozen || importFile) &&
					spec.registry &&
					!pinned &&
					!peer &&
					field !== "optionalDependencies"
				)
					throw new Error("missing lock entry");
				const replacing = selection && pinned && pinned !== installed;
				const scripts = actual.pkg?.scripts || {};
				const hasInstallScript =
					actual.pkg && !replacing
						? ["preinstall", "install", "postinstall"].some(
								k => typeof scripts[k] === "string"
							)
						: locked?.hasInstallScript
							? true
							: null;
				const archive =
					selection && !noCache && !selected && pinned && locked?.name === spec.name
						? archiveEvidence(cache, spec.name, pinned, locked.dist)
						: "unknown";
				const id = imported?.pkgPath || (replacing ? key : actual.dir || key);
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
					reason,
					placement: actual.placement || null,
					...(selection && {
						download: offline
							? "offline"
							: !spec.registry
								? "unknown"
								: noCache || refreshCache || archive === "missing"
									? "may-be-required"
									: archive === "candidate-unverified"
										? "only-if-invalid"
										: "unknown",
						cacheReuse: noCache
							? "disabled"
							: refreshCache && !offline
								? "refresh"
								: archive,
						lockChange:
							importFile || foreignLock
								? "not-written"
								: !lockEnabled
									? "disabled"
									: frozen
										? "unchanged"
										: !spec.registry
											? "unknown"
											: selected
												? "update-candidate"
												: pinned
													? "unchanged-candidate"
													: "add-candidate",
						resolution: !spec.registry
							? "not-evaluated"
							: pinned && !selected
								? "local-lock"
								: "needs-resolution",
						scriptApproval: ignoreScripts
							? "ignored"
							: hasInstallScript === false && action === "reuse-candidate"
								? "not-needed-current"
								: hasInstallScript &&
									  !selected &&
									  pinned &&
									  locked?.name === spec.name
									? approval(spec.name, pinned)
									: "unknown",
						finalPlacement: !spec.registry
							? "unknown"
							: direct && !peer
								? owner === "."
									? "root-link-candidate"
									: "member-link-candidate"
								: action === "reuse-candidate" && actual.placement
									? actual.placement + "-candidate"
									: "unknown",
					}),
					conflict: !!(
						installed &&
						spec.registry &&
						((!matches && spec.type !== "tag") || (pinned && pinned !== installed))
					),
					...(ignoreScripts && { scripts: "ignored" }),
					hasInstallScript,
				});
				const child = replacing || (importFile && pinned) ? locked : actual.pkg || locked;
				if (!child || !id || visited.has(id)) continue;
				visited.add(id);
				if (visited.size > 20000) throw new Error("graph exceeds limit");
				queue.push({
					id,
					lockPath: imported?.pkgPath,
					pkg: child,
					dir: replacing ? undefined : actual.dir,
					owner: name + "@" + (semver.valid(child.version) || "?"),
					direct: false,
					resolve,
					ancestors: resolve
						? [...ancestors, { name: spec.name, version: child.version }]
						: [],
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

exports.health = (root, cache, warnings) => {
	const modules = path.join(root, "node_modules");
	const queue = [modules];
	let brokenLinks = 0;
	let incomplete = 0;
	let unreadable = 0;
	const directory = dir => fs.existsSync(dir) && fs.lstatSync(dir).isDirectory();
	if (directory(modules)) {
		for (const dir of queue) {
			for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
				const file = path.join(dir, item.name);
				if (item.isSymbolicLink() && !fs.existsSync(file)) brokenLinks++;
				if (
					dir === modules &&
					item.isDirectory() &&
					(item.name.startsWith("@") || item.name === ".bin")
				)
					queue.push(file);
			}
		}
		for (const name of [".np", ".npd"]) {
			const store = path.join(modules, name);
			try {
				if (directory(store)) incomplete += require("../store/state").incomplete(store);
			} catch {
				unreadable++;
			}
		}
	}
	const crossVolume = fs.existsSync(cache)
		? fs.statSync(cache).dev !== fs.statSync(directory(modules) ? modules : root).dev
		: null;
	const writeGuard = fs.existsSync(path.join(root, ".np-lock-write"));
	if (crossVolume)
		warnings.push("Cache and project use different volumes. Copies may replace clones.");
	if (writeGuard) warnings.push("Check for another installer before inspecting .np-lock-write.");
	if (brokenLinks || incomplete)
		warnings.push(
			"Broken links or unfinished stages found. Retry install after checking the lock and script policy."
		);
	if (unreadable) warnings.push("Installation state could not be fully inspected.");
	return { crossVolume, brokenLinks, incomplete, writeGuard, unreadable };
};

exports.migration = (root, settings) => {
	const rows = [];
	const pkg = read(path.join(root, "package.json"));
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
		if (![2, 3].includes(data.lockfileVersion)) continue;
		const declarations = new Set();
		for (const field of project.orderedFields(project.fields)) {
			for (const [name, raw] of Object.entries(pkg[field] || {})) {
				if (!validName(name) || declarations.has(name)) continue;
				declarations.add(name);
				const item = data.packages?.["node_modules/" + name];
				const version = semver.valid(item?.version);
				const range = typeof raw === "string" && semver.validRange(raw);
				const conflict = !!(version && range && !semver.satisfies(version, range));
				const action = !item
					? "missing"
					: item.link
						? "review-link"
						: item.optional || field === "optionalDependencies"
							? "excluded-optional"
							: conflict
								? "range-conflict"
								: !version || !range || !item.integrity
									? "review"
									: "candidate";
				rows.push({ file, name, field, version, conflict, action });
			}
		}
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
