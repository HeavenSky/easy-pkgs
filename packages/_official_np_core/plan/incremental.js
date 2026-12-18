// 只跳过锁、来源、实体和每条链接都能重新证明的普通 registry 分支.
// 索引只有摘要, 不能提供路径、审批、版本或锁文件内容.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const semver = require("semver");
const npa = require("../spec/npa");
const { assertManifest } = require("../lock/lock_url");
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const simple = name => /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name);
const nonempty = value => value && Object.keys(value).length > 0;
const complex = (pkg, options) =>
	pkg.hasInstallScript ||
	pkg.gypfile ||
	pkg.deprecated ||
	pkg.dist?.runtimeTarball ||
	pkg.os ||
	pkg.cpu ||
	pkg.libc ||
	nonempty(pkg.bundleDependencies) ||
	nonempty(pkg.bundledDependencies) ||
	(nonempty(pkg.optionalDependencies) && !options.ignoreOptionalDependencies) ||
	Object.keys(pkg.peerDependencies || {}).some(
		name => !Object.prototype.hasOwnProperty.call(pkg.dependencies || {}, name)
	) ||
	["install", "preinstall", "postinstall"].some(key => pkg.scripts?.[key]);

function read(file) {
	try {
		const stat = fs.lstatSync(file);
		if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return null;
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

// 有 bin 的分支要同时验证入口和父目录的 shim, 不能因为包目录还在就跳过修复.
function bins(installed, dir, binDir, flat, nodes) {
	if (!installed.bin) return true;
	if (process.platform === "win32") return false;
	const bins =
		typeof installed.bin === "string"
			? { [path.basename(installed.name)]: installed.bin }
			: installed.bin;
	for (const [name, value] of Object.entries(bins)) {
		if (!/^[a-z0-9_][a-z0-9_.-]*$/i.test(name) || typeof value !== "string") return false;
		const source = fs.realpathSync.native(path.join(dir, value));
		if (!source.startsWith(dir + path.sep)) return false;
		const src = fs.statSync(source);
		const file = path.join(binDir, name);
		const stat = fs.lstatSync(file);
		if (!src.isFile() || !(src.mode & 0o111)) return false;
		if (flat) {
			if (!stat.isSymbolicLink() || fs.realpathSync.native(file) !== source) return false;
		} else {
			if (!stat.isFile() || !(stat.mode & 0o111) || stat.size > 65536) return false;
			const text = fs.readFileSync(file, "utf8");
			if (!text.includes(path.relative(binDir, source))) return false;
			nodes.push(digest(text));
		}
		nodes.push([name, src.size, src.mtimeMs, src.mode]);
	}
	return true;
}

function branch(root, options, adapter, cache, lock) {
	const { store, flat, utils, archive } = adapter;
	const nodes = [];
	const entries = new Map();
	const seen = new Set();
	const edges = [
		{
			name: root.name,
			spec: root.version,
			base: options.storeDir,
			binDir: options.binDir || path.join(options.storeDir, ".bin"),
			where: "",
		},
	];
	for (const edge of edges) {
		const { name, spec, base, where } = edge;
		if (!simple(name) || typeof spec !== "string" || !spec || options.binaryMirrors[name])
			return;
		const arg = npa(name + "@" + spec);
		if (!arg.registry || arg.type === "alias") return;
		const imported = options.packageLock?.(where, name, arg);
		const pkg = imported?.manifest || lock[arg.raw];
		if (
			!pkg?.dist?.tarball ||
			pkg.name !== name ||
			complex(pkg, options) ||
			!semver.valid(pkg.version) ||
			(arg.type !== "tag" && !semver.satisfies(pkg.version, arg.fetchSpec))
		)
			return;
		const link = path.join(base, name);
		if (!fs.lstatSync(link).isSymbolicLink()) return;
		const dir = fs.realpathSync.native(link);
		if (!dir.startsWith(store + path.sep)) return;
		const identity = archive(pkg, options, imported?.pkgPath);
		entries.set(arg.raw, pkg);
		const relative = path.relative(store, dir);
		nodes.push([
			arg.raw,
			relative,
			identity,
			adapter.imported?.get(arg.raw) || digest(utils.omitPackage(pkg)),
		]);
		let info = cache.get(dir);
		if (!info) {
			const installed = read(path.join(dir, "package.json"));
			if (
				!installed ||
				complex(installed, options) ||
				fs.existsSync(path.join(dir, "binding.gyp"))
			)
				return;
			assertManifest(installed);
			const stat = fs.statSync(dir);
			const version = flat
				? installed.version
				: relative.split(path.sep)[0].slice(name.length + 1);
			info = {
				installed,
				dir,
				identity,
				version,
				signature: digest([installed, stat.ino, stat.mtimeMs]),
			};
			cache.set(dir, info);
		}
		const { installed } = info;
		if (
			installed.name !== name ||
			installed.version !== pkg.version ||
			info.identity !== identity ||
			digest(installed.dependencies || {}) !== digest(pkg.dependencies || {})
		)
			return;
		if (!bins(installed, dir, edge.binDir, flat, nodes)) return;
		if (seen.has(dir)) continue;
		seen.add(dir);
		nodes.push(info.signature);
		const next = flat
			? path.join(dir, "node_modules")
			: path.resolve(dir, name.startsWith("@") ? "../.." : "..");
		for (const [child, range] of Object.entries(installed.dependencies || {})) {
			if (options.ignoreOptionalDependencies && installed.optionalDependencies?.[child])
				return;
			if (options.resolution.mayOverride({ name: child, version: range })) return;
			edges.push({
				name: child,
				spec: range,
				base: next,
				binDir: path.join(dir, "node_modules", ".bin"),
				where: imported?.pkgPath || "",
			});
		}
	}
	return { hash: digest(nodes), entries, dirs: [...seen].map(dir => cache.get(dir)) };
}

function collect(pkgs, options, adapter, lock) {
	const result = new Map();
	const cache = new Map();
	for (const pkg of pkgs) {
		if (pkg.alias || pkg.optional || pkg.workspaceProtocol) continue;
		try {
			const group = branch(pkg, options, adapter, cache, lock);
			if (group) result.set(pkg, group);
		} catch {
			// 缺失、换源、声明变化或派生数据不可用, 交还原安装器校验.
		}
	}
	return result;
}

function restore(group, options, flat) {
	if (options.lockPackages) {
		for (const [key, pkg] of group.entries) options.lockPackages[key] = pkg;
	}
	for (const { installed, dir, version } of group.dirs) {
		const name = installed.name;
		const previous = options.latestVersions.get(name);
		if (!previous || semver.gt(version, previous)) {
			options.latestVersions.set(name, version);
			if (flat) options.latestPackages.set(name, dir);
		}
		if (!options.packageVersions[name]) options.packageVersions[name] = new Set();
		options.packageVersions[name].add(installed.version);
		options.visitedStoreDirs.add(dir);
		options.scriptNeeds.set(dir, { required: true, roots: new Map() });
	}
}

module.exports = async function incremental(pkgs, options, adapter) {
	const skip = new Set();
	const result = { skip, save: async () => {} };
	if (
		!options.installRoot ||
		!options.cacheDir ||
		adapter.utils.isSudo() ||
		options.refreshCache ||
		options.rebuild ||
		options.enableWorkspace ||
		options.ungzipDir ||
		options.global ||
		options.globalRootDeclarer ||
		options.gitPrepareChild ||
		options.signal?.aborted ||
		options.publicHoistPattern ||
		options.engineStrict ||
		options.registryOnly ||
		options.forbiddenLicensesRegex ||
		options.autoFixVersion ||
		options.flatten ||
		options.scriptPolicy?.strict ||
		options.resolution.hasNestedOverrides ||
		(!options.lockPackages && !options.packageLock && !options.importedLockfile) ||
		path.resolve(options.root, "node_modules") !== path.resolve(options.storeDir)
	)
		return result;
	const { flat, utils } = adapter;
	const dir = path.join(options.storeDir, flat ? ".npd" : ".np");
	const file = path.join(dir, ".np-graph-v1.json");
	const policy = digest([
		1,
		flat,
		process.version,
		process.platform,
		process.arch,
		options.rootFields,
		options.ignoreOptionalDependencies,
		options.legacyPeerDeps,
		options.mirror?.binaryOrder,
		!!options.packageLock,
		!!options.importedLockfile,
	]);
	// npm 导入路径在解压后会把归档里的元数据合入 manifest, 指纹必须取合并前的锁输入.
	if (options.importedLockfile || options.frozenLockfile)
		adapter.imported = new Map(
			Object.entries(options.dependenciesTree).map(([key, pkg]) => [
				key,
				digest(utils.omitPackage(pkg)),
			])
		);
	const previous = read(file);
	const records = {};
	const physical = () => {
		if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(options.storeDir).isDirectory())
			return false;
		adapter.store = fs.realpathSync.native(dir);
		return true;
	};
	if (previous?.policy === policy && previous.roots) {
		try {
			if (!physical()) return result;
			const groups = collect(pkgs, options, adapter, options.dependenciesTree || {});
			const consumers = new Map();
			const invalid = new Set();
			for (const [pkg, group] of groups) {
				if (previous.roots[digest(pkg.name)] !== group.hash) continue;
				for (const info of group.dirs) {
					if (!consumers.has(info)) consumers.set(info, new Set());
					consumers.get(info).add(pkg);
				}
			}
			await Promise.all(
				[...consumers].map(async ([{ dir, identity }, owners]) => {
					const state = await utils.getInstallState(dir).catch(() => null);
					if (
						!state?.done ||
						state.stage ||
						state.scripts === "skipped" ||
						state.archive !== identity
					)
						for (const pkg of owners) invalid.add(pkg);
				})
			);
			for (const [pkg, group] of groups) {
				const id = digest(pkg.name);
				if (previous.roots[id] !== group.hash || invalid.has(pkg)) continue;
				restore(group, options, flat);
				records[id] = group.hash;
				skip.add(pkg);
			}
		} catch {
			return result;
		}
	}
	if (skip.size)
		options.console.info("[graph] reused %d of %d locked branches", skip.size, pkgs.length);
	result.save = async () => {
		if (options.failures.length || options.optionalFailures.length) return;
		let temp;
		try {
			if (!physical()) return;
			const changed = pkgs.filter(pkg => !skip.has(pkg));
			const groups = collect(
				changed,
				options,
				adapter,
				options.lockPackages || options.dependenciesTree || {}
			);
			for (const [pkg, group] of groups) records[digest(pkg.name)] = group.hash;
			if (!Object.keys(records).length) return;
			const roots = Object.fromEntries(
				Object.keys(records)
					.sort()
					.map(key => [key, records[key]])
			);
			const data = JSON.stringify({ policy, roots });
			if (data === JSON.stringify(previous)) return;
			temp = file + "." + randomUUID() + ".tmp";
			await fs.promises.writeFile(temp, data, { flag: "wx" });
			await fs.promises.rename(temp, file);
		} catch {
			if (temp) await fs.promises.rm(temp, { force: true }).catch(() => {});
		}
	};
	return result;
};
