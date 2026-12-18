"use strict";

const path = require("path");
const fs = require("fs/promises");
const { rmSync } = require("fs");
const { createHash, randomUUID } = require("crypto");
const fse = require("fs-extra");
const utils = require("./utils");
const installState = require("./install_state");
const tree = require("./_core/store/copy");
const { REGISTRY_TYPES, ALIAS_TYPES } = require("./npa_types");

const hash = input => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const stagingKey = Symbol("installation staging");

exports.acquire = async options => {
	if (options.packageLock || options.ungzipDir) return async () => {};
	const store = utils.getPackagesDir(options.storeDir);
	await fs.mkdir(store, { recursive: true });
	const file = path.join(store, ".npd-install.lock");
	const deadline = Date.now() + 30 * 60 * 1000;
	for (;;) {
		let lock;
		try {
			lock = await fs.open(file, "wx");
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
			await reapAbandonedLock(file);
			if (Date.now() >= deadline) throw utils.userError(`timed out waiting for ${file}`);
			await utils.sleep(100);
			continue;
		}
		try {
			await lock.writeFile(String(process.pid));
		} catch (error) {
			await lock.close();
			await fs.rm(file, { force: true });
			throw error;
		}
		await lock.close();
		const onExit = () => rmSync(file, { force: true });
		process.once("exit", onExit);
		let released = false;
		return async () => {
			if (released) return;
			try {
				const staging = options.cache[stagingKey];
				if (staging) {
					await fs.rm(staging.dir, { recursive: true, force: true, maxRetries: 3 });
					if (staging.createdRoot)
						await fs.rmdir(staging.root).catch(error => {
							if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code))
								throw error;
						});
				}
			} finally {
				await fs.rm(file, { force: true });
				released = true;
				process.removeListener("exit", onExit);
			}
		};
	}
};

async function reapAbandonedLock(file) {
	const owner = Number(
		await fs.readFile(file, "utf8").catch(error => {
			if (error.code !== "ENOENT") throw error;
			return "";
		})
	);
	if (!Number.isSafeInteger(owner) || owner <= 0 || ownerIsAlive(owner)) return;
	// 等待同一个失效持有者的进程只允许一个执行清理，避免删除新的持有者。
	const reaper = `${file}.${owner}`;
	const handle = await fs.open(reaper, "wx").catch(error => {
		if (error.code !== "EEXIST") throw error;
	});
	if (!handle) return;
	try {
		const current = await fs.readFile(file, "utf8").catch(error => {
			if (error.code !== "ENOENT") throw error;
			return "";
		});
		if (Number(current) === owner && !ownerIsAlive(owner)) await fs.rm(file, { force: true });
	} finally {
		await handle.close();
		await fs.rm(reaper, { force: true });
	}
}

function ownerIsAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code !== "ESRCH";
	}
}

// 只借用原有的短路径暂存, 不读取旧槽位, 也不清理其他进程或旧版本的文件.
exports.createStaging = async options => {
	const root = options.cacheDir
		? path.join(options.cacheDir, "np-content")
		: path.join(utils.getPackagesDir(options.storeDir), ".content");
	const dir = path.join(root, hash(randomUUID()));
	for (let attempt = 0; ; attempt++) {
		const createdRoot = await fs.mkdir(root, { recursive: true, mode: 0o700 });
		try {
			if (!(await fs.lstat(root)).isDirectory())
				throw utils.userError("Invalid npd staging directory");
			await fs.mkdir(dir, { mode: 0o700 });
			options.cache[stagingKey] = { root, dir, createdRoot };
			return;
		} catch (err) {
			// 另一项目恰好回收了它创建的空父目录.
			if (err.code !== "ENOENT" || attempt >= 2) throw err;
		}
	}
};

exports.contentOptions = (options, request, reuse = true) => {
	const registry = REGISTRY_TYPES.includes(request.type) || request.type === ALIAS_TYPES;
	const contentRoot = options.cache[stagingKey].dir;
	const storeDir = registry ? contentRoot : path.join(contentRoot, "local");
	return new Proxy(options, {
		get(target, name) {
			if (name === "storeDir") return storeDir;
			if (name === "lockedStoreDir")
				return reuse && !target.rebuild ? target.storeDir : undefined;
			if (name === "sourceWorkRoot") return contentRoot;
			if (name === "pristineContent") return true;
			if (name === "ungzipDir" || name === "rebuild") return undefined;
			return target[name];
		},
	});
};

// 用声明最近出现的顺序区分 peer 候选。重复访问同一声明不会为环增加新状态。
exports.environmentKey = (ancestors, root, names) => {
	if (names.size === 0) return [];
	const raw = new Map();
	const nearest = new Map();
	const first = new Map();
	const remember = (map, name, info, moveToEnd) => {
		if (!map.has(name)) map.set(name, new Set());
		const specs = map.get(name);
		if (moveToEnd) specs.delete(info);
		specs.add(info);
	};
	const sorted = map =>
		[...map].sort(([a], [b]) => a.localeCompare(b)).map(([name, specs]) => [name, [...specs]]);
	for (const ancestor of [root, ...ancestors]) {
		const declared = Object.entries(ancestor.dependencies)
			.filter(([name]) => names.has(name))
			.map(([name, spec]) => [
				name,
				spec,
				/^(?:file:|\.{1,2}[\\/]|[\\/]|[a-z]:[\\/])/i.test(spec) ? ancestor.where : "",
			]);
		for (const [name, spec, origin] of declared) {
			remember(raw, name, JSON.stringify([spec, origin, ancestor.resolutionKey]), true);
		}
		const providerContext = hash(sorted(raw));
		for (const [name, spec, origin] of declared) {
			const info = JSON.stringify([spec, origin, ancestor.resolutionKey, providerContext]);
			remember(nearest, name, info, true);
			remember(first, name, info, false);
		}
	}
	return [sorted(nearest), sorted(first)];
};

// 传播实际子图会查询的声明名。发现新的查询后再计算实例，已取得的归档在各轮间复用。
exports.propagateNames = (nodes, namesByContent) => {
	const parents = new Map();
	for (const node of nodes) {
		for (const { node: child } of node.edges) {
			if (child.error) continue;
			if (!parents.has(child.identity)) parents.set(child.identity, new Set());
			parents.get(child.identity).add(node.identity);
		}
	}
	const pending = new Set([...parents.keys()].filter(id => namesByContent.get(id).size));
	let changed = false;
	for (const child of pending) {
		pending.delete(child);
		const needed = namesByContent.get(child);
		for (const parent of parents.get(child) || []) {
			const declared = namesByContent.get(parent);
			const before = declared.size;
			for (const name of needed) declared.add(name);
			if (declared.size !== before) {
				changed = true;
				pending.add(parent);
			}
		}
	}
	return changed;
};

exports.contentKey = (packageInfo, dir, owner) => {
	const identity =
		packageInfo._npdRegistryIdentity || packageInfo._contentHash || packageInfo._resolved || "";
	const relative = utils.parsePackageStorePath(dir);
	return hash([relative || dir, identity, owner]);
};

// 分组比较内容及已解析的边。节点合并后沿有序边遍历，独立于并发发现顺序，包括成环的图。
exports.assignInstances = async (nodes, storeDir) => {
	const ordered = [...nodes];
	const uses = new Map();
	for (const node of ordered) uses.set(node.sourceDir, (uses.get(node.sourceDir) || 0) + 1);
	const states = new Map(ordered.map(node => [node, node.identity]));
	for (;;) {
		const groups = new Map();
		const next = new Map();
		for (const node of ordered) {
			const pattern = JSON.stringify([
				states.get(node),
				node.edges.map(edge => [edge.name, states.get(edge.node) || null]),
			]);
			if (!groups.has(pattern)) groups.set(pattern, groups.size + 1);
			next.set(node, groups.get(pattern));
		}
		const previousSize = new Set(states.values()).size;
		for (const [node, group] of next) states.set(node, group);
		if (groups.size === previousSize) break;
	}

	const representatives = new Map();
	const groupsByContent = new Map();
	const contextual = new Set();
	const parents = new Map();
	for (const node of ordered) {
		const group = states.get(node);
		representatives.set(group, node);
		if (!groupsByContent.has(node.identity)) groupsByContent.set(node.identity, new Set());
		groupsByContent.get(node.identity).add(group);
		if (node.contextual) contextual.add(group);
		for (const { node: child } of node.edges) {
			if (!child || child.error) continue;
			const target = states.get(child);
			if (!parents.has(target)) parents.set(target, new Set());
			parents.get(target).add(group);
		}
	}
	for (const groups of groupsByContent.values()) {
		if (groups.size > 1) for (const group of groups) contextual.add(group);
	}
	for (const group of contextual) {
		for (const parent of parents.get(group) || []) contextual.add(parent);
	}

	const entries = await fs.readdir(utils.getPackagesDir(storeDir)).catch(error => {
		if (error.code !== "ENOENT") throw error;
		return [];
	});
	const existing = new Set(entries);
	const paths = new Map();
	for (const node of ordered) {
		const group = states.get(node);
		const original = utils.parsePackageStorePath(node.sourceDir);
		node.canMove = uses.get(node.sourceDir) === 1 && original?.source?.startsWith("registry.");
		if (!paths.has(group)) {
			let source = original?.source;
			const bare = utils.getPackageStorePath(storeDir, node.package, source);
			const originalEntry = storeEntry(bare, node.package.name);
			const version = String(node.package.version);
			const prefix = `_${node.package.name.replace(/\//g, "_")}@${version}${version.includes("+") ? "." : "+"}`;
			const hasPreviousInstance = entries.some(
				entry => entry !== originalEntry && entry.startsWith(prefix)
			);
			if (contextual.has(group) || hasPreviousInstance) {
				const identity = hash(canonicalGraph(group, representatives, states));
				const kind = source?.split(".")[0] || "registry";
				const suffix = `${kind}.${identity.slice(0, kind === "registry" ? 32 : 8)}`;
				const candidate = utils.getPackageStorePath(storeDir, node.package, suffix);
				if (
					contextual.has(group) ||
					existing.has(storeEntry(candidate, node.package.name))
				) {
					source = suffix;
					node.instanceId = identity;
				}
			}
			paths.set(group, {
				dir: utils.getPackageStorePath(storeDir, node.package, source),
				identity: node.instanceId,
			});
		}
		const instance = paths.get(group);
		node.dir = instance.dir;
		node.instanceId = instance.identity;
	}
};

function storeEntry(dir, name) {
	return path.basename(name.startsWith("@") ? path.dirname(dir) : dir);
}

function canonicalGraph(root, representatives, states) {
	const order = [root];
	const indices = new Map([[root, 0]]);
	return Array.from(iterate());

	function* iterate() {
		for (const group of order) {
			const node = representatives.get(group);
			const links = node.edges.map(edge => {
				const next = states.get(edge.node);
				if (next === undefined) return [edge.name, null];
				if (!indices.has(next)) {
					indices.set(next, order.length);
					order.push(next);
				}
				return [edge.name, indices.get(next)];
			});
			yield [node.identity, links];
		}
	}
}

exports.materialize = async (node, options) => {
	const done = await utils.getInstallState(node.dir);
	const links = instanceLinks(node);
	const installed = await utils.readJSON(path.join(node.dir, "package.json"));
	if (done?.done && installed.name && done.context && done.context !== node.instanceId) {
		throw new Error(`installation instance does not match the store entry: ${node.dir}`);
	}
	if (
		done?.done &&
		installed.name &&
		(done.content === node.identity ||
			(!done.content && (await matchesLegacy(node, installed)))) &&
		(done.links === links || !done.links)
	) {
		if (!done.content) {
			await installState.update(node.dir, { content: node.identity, links });
		}
		return { exists: true, stage: await utils.getResumeStage(node.dir, options) };
	}

	// 旧项目实例只供核对同一安装, 不能把其中的脚本产物复制给新实例.
	if (node.freshSource) node.sourceDir = (await node.freshSource()).dir;
	const parent = path.dirname(node.dir);
	await fs.mkdir(parent, { recursive: true });
	const staging = await utils.makeWorkDir(utils.getPackagesDir(options.storeDir), ".i-");
	const candidate = path.join(staging, "contents");
	const backup = path.join(staging, "previous");
	let keepBackup = false;
	try {
		// 同一份包若用于多个 peer 实例, 不能在第一个实例安装时移走源目录.
		let moved = false;
		if (node.canMove) {
			try {
				await fs.rename(node.sourceDir, candidate);
				moved = true;
			} catch (error) {
				if (error.code !== "EXDEV") throw error;
			}
		}
		if (!moved) {
			const files = node.package._npdRegistryIdentity && tree.scan(node.sourceDir);
			if (files) await tree.copy(node.sourceDir, candidate, files, options.cache);
			else await fse.copy(node.sourceDir, candidate);
		}
		const marker = {
			done: true,
			stage: utils.FIRST_INSTALL_STAGE,
			content: node.identity,
			links,
			context: node.instanceId,
		};
		try {
			await fs.rename(candidate, node.dir);
		} catch (error) {
			if (
				!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code) ||
				!(await utils.exists(path.join(node.dir, "package.json")))
			)
				throw error;
			const current = await utils.getInstallState(node.dir);
			if (current?.done && current.content === node.identity && current.links === links) {
				return { exists: true, stage: await utils.getResumeStage(node.dir, options) };
			}
			await fs.rename(node.dir, backup);
			try {
				await fs.rename(candidate, node.dir);
			} catch (publishError) {
				keepBackup = true;
				await fs.rename(backup, node.dir);
				keepBackup = false;
				throw publishError;
			}
		}
		await installState.update(node.dir, { ...marker, scripts: undefined });
		return { exists: false };
	} finally {
		if (!keepBackup) await fs.rm(staging, { recursive: true, force: true });
	}
};

function instanceLinks(node) {
	return hash(node.edges.map(edge => [edge.name, edge.node.dir || null]));
}

exports.hasCurrentInstance = async node => {
	const state = await utils.getInstallState(node.dir);
	return state?.done && state.content === node.identity && state.links === instanceLinks(node);
};

async function matchesLegacy(node, installed) {
	if (node.instanceId) return false;
	const expected = await utils.readJSON(path.join(node.sourceDir, "package.json"));
	if (
		expected._npdRegistryIdentity !== installed._npdRegistryIdentity ||
		expected._contentHash !== installed._contentHash ||
		utils.stripUrlAuth(expected._resolved) !== utils.stripUrlAuth(installed._resolved)
	)
		return false;
	for (const edge of node.edges) {
		if (!edge.node.dir) return false;
		const linked = await fs
			.realpath(path.join(node.dir, "node_modules", edge.name))
			.catch(() => null);
		const target = await fs.realpath(edge.node.dir).catch(() => null);
		if (!linked || linked !== target) return false;
	}
	return true;
}
