// np-x prune: 从根目录与各 workspace 的 node_modules 出发沿链接遍历, 删除 .np 中不再被引用的 <name>@<version> 目录
const path = require("node:path");
const fs = require("node:fs/promises");
const utils = require("./utils");
const installState = require("./install_state");
const planManifestPrune = require("./_core/plan/prune")(require("./dependency_types"), utils);

module.exports = async ({ root, dryRun = false, only = [] }) => {
	const { workspaceRoots, workspacesMap } = await utils.readWorkspaces(root);
	const projects = [root, ...workspaceRoots.filter(dir => dir !== root)];
	// 链接的 realpath 都是真实路径, root 或 node_modules 经符号链接访问时 storeRoot 不取真实路径会把全部条目判为不可达
	const storePath = path.join(root, "node_modules", utils.STORE_DIR);
	const storeRoot = await fs.realpath(storePath).catch(error => {
		if (error.code !== "ENOENT") throw error;
		return storePath;
	});
	let entries;
	try {
		entries = (await fs.readdir(storeRoot)).filter(
			entry => entry.includes("@") && !entry.startsWith(".")
		);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		if (!only.length) return { removed: [], kept: 0, links: [] };
		entries = [];
	}

	const hoistDir = path.join(storeRoot, "node_modules");
	const { reachable, links: plannedLinks } = await planManifestPrune({
		projects,
		only,
		storeRoot,
		entries,
		hoistDir,
	});
	const links = only.length ? plannedLinks : [];
	const removed = entries.filter(entry => !reachable.has(entry)).sort();
	if (!dryRun) {
		const allEntries = new Set(entries);
		const removedEntries = new Set(removed);
		for (const link of links) {
			await fs.unlink(link).catch(error => {
				if (error.code !== "ENOENT") throw error;
			});
		}
		await installState.removeEntries(
			storeRoot,
			entry => removedEntries.has(entry) || !allEntries.has(entry)
		);
		for (const entry of removed) await utils.rimraf(path.join(storeRoot, entry));
		if (!only.length) {
			for (const link of plannedLinks) {
				await fs.unlink(link).catch(error => {
					if (error.code !== "ENOENT") throw error;
				});
			}
		}
		require("./_core/plan/graph").refresh(storeRoot, root, workspacesMap);
	}
	return { removed, kept: entries.length - removed.length, links };
};
