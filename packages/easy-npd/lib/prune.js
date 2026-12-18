// npd-x prune: 从 node_modules 顶层链接出发遍历依赖链接, 删除 node_modules/.npd 下不再被引用的 _<name>@<version>@<name> 目录
"use strict";

const path = require("path");
const fs = require("fs/promises");
const utils = require("./utils");
const installState = require("./install_state");
const planManifestPrune = require("./_core/plan/prune")(require("./dependency_types"), utils);

// .npd 下的包版本目录: _name@version@name, scope 包为 _@scope_name@version@@scope, 包本体在其下的 name 子目录
const isStoreEntry = name => name.startsWith("_") && name.includes("@");

function ignoreMissing(error) {
	if (error.code !== "ENOENT") throw error;
}

module.exports = async ({ root, dryRun = false, only = [] }) => {
	// 链接目标都按 realpath 比较, node_modules 或 --root 经过符号链接时不取 realpath 会把所有包都判为不可达
	const linkedStoreDir = path.join(root, "node_modules");
	const storeDir = (await fs.realpath(linkedStoreDir).catch(ignoreMissing)) || linkedStoreDir;
	const packagesPath = utils.getPackagesDir(storeDir);
	const packagesDir = (await fs.realpath(packagesPath).catch(ignoreMissing)) || packagesPath;
	const names = await fs.readdir(packagesDir).catch(ignoreMissing);
	if (!names && only.length === 0) {
		return { removed: [], kept: 0, links: [] };
	}
	const entries = (names || []).filter(isStoreEntry);

	const { reachable, links } = only.length
		? await planManifestPrune({ projects: [root], only, storeRoot: packagesDir, entries })
		: { reachable: await findReachable(storeDir, packagesDir), links: [] };
	const removed = entries.filter(entry => !reachable.has(entry)).sort();
	if (!dryRun) {
		for (const link of links) {
			await fs.unlink(link).catch(error => {
				if (error.code !== "ENOENT") throw error;
			});
		}
		const kept = new Set(entries.filter(entry => reachable.has(entry)));
		await installState.removeEntries(packagesDir, entry => !kept.has(entry));
		for (const entry of removed) await utils.rimraf(path.join(packagesDir, entry));
		require("./_core/plan/graph").refresh(packagesDir, root);
	}
	return { removed, kept: entries.length - removed.length, links };
};

async function findReachable(storeDir, packagesDir) {
	const reachable = new Set();
	const visitedDirs = new Set();
	// 扫描一个 node_modules 目录: 链接到包版本目录的条目记为可达并继续扫描该包的 node_modules
	const scan = async (dir, isTopLevel) => {
		if (visitedDirs.has(dir)) return;
		visitedDirs.add(dir);
		const names = await fs.readdir(dir).catch(ignoreMissing);
		if (!names) return;
		for (const name of names) {
			if (name.startsWith(".") || (isTopLevel && isStoreEntry(name))) continue;
			const full = path.join(dir, name);
			if (name.startsWith("@")) {
				await scan(full, false);
				continue;
			}
			const stat = await fs.lstat(full).catch(ignoreMissing);
			if (!stat) continue;
			if (!stat.isSymbolicLink()) {
				if (stat.isDirectory()) await scan(path.join(full, "node_modules"), false);
				continue;
			}
			const target = await fs.realpath(full).catch(ignoreMissing);
			if (!target) continue;
			const relative = path.relative(packagesDir, target);
			const entry = relative.split(path.sep)[0];
			if (!relative.startsWith("..") && !path.isAbsolute(relative) && isStoreEntry(entry)) {
				reachable.add(entry);
			}
			// 包本体可能再链接自己的依赖; 本地目录依赖链接到项目外, 它的 node_modules 同样可能链接进来
			await scan(path.join(target, "node_modules"), false);
		}
	};
	await scan(storeDir, true);
	return reachable;
}
