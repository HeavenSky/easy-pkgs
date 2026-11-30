const path = require("node:path");
const fs = require("node:fs/promises");
const chalk = require("chalk");
const utils = require("./utils");

module.exports = async options => {
	const pkgs = options.pkgs;
	options.console = options.console || console;

	const uninstalled = [];
	for (const pkg of pkgs) {
		const succeed = await uninstall(pkg, options);
		if (succeed) {
			uninstalled.push(pkg);
		}
	}

	return uninstalled;
};

// 卸载后移除 root/node_modules 与 .np/node_modules 下已无人使用的提升链接;
// 仍被任一 package.json 声明, 本身是 workspace, 或被 .np 中其他包依赖时保留
module.exports.cleanupHoistedLinks = async (root, names, logger = console) => {
	const nodeModules = path.join(root, "node_modules");
	const storeDir = path.join(nodeModules, utils.STORE_DIR);
	const { workspacesMap } = await utils.readWorkspaces(root);
	const pkgs = [
		await utils.readJSON(path.join(root, "package.json")),
		...[...workspacesMap.values()].map(info => info.package),
	];
	const declared = new Set();
	for (const pkg of pkgs) {
		// 含 --include 安装的 <type>Dependencies: 卸载时不知道当初传了哪些类型, 按全部声明保留链接
		for (const field of Object.keys(pkg).filter(
			key => key === "dependencies" || key.endsWith("Dependencies")
		)) {
			if (pkg[field] && typeof pkg[field] === "object" && !Array.isArray(pkg[field])) {
				for (const name in pkg[field]) declared.add(name);
			}
		}
	}
	let storeEntries = [];
	try {
		storeEntries = await fs.readdir(storeDir);
	} catch (err) {
		if (err.code !== "ENOENT") throw err;
		return;
	}
	for (const name of names) {
		if (declared.has(name) || workspacesMap.has(name)) continue;
		const selfPrefix = `${name.replace("/", "+")}@`;
		let required = false;
		for (const entry of storeEntries) {
			if (entry === "node_modules" || entry.startsWith(".") || entry.startsWith(selfPrefix))
				continue;
			if (await utils.exists(path.join(storeDir, entry, "node_modules", name))) {
				required = true;
				break;
			}
			const at = entry.lastIndexOf("@");
			if (at <= 0) continue;
			const pkgName = entry.slice(0, at).replace("+", "/");
			const file = path.join(storeDir, entry, "node_modules", pkgName, "package.json");
			const data = await fs.readFile(file, "utf8").catch(err => {
				if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
			});
			if (data) {
				const manifest = JSON.parse(data);
				if (
					[
						manifest.dependencies,
						manifest.optionalDependencies,
						manifest.peerDependencies,
					].some(deps => deps && Object.prototype.hasOwnProperty.call(deps, name))
				) {
					required = true;
					break;
				}
			}
		}
		if (required) continue;
		for (const linkDir of [
			path.join(nodeModules, name),
			path.join(storeDir, "node_modules", name),
		]) {
			if (await utils.isStoreLink(linkDir)) {
				await utils.rimraf(linkDir);
				logger.log(
					"%s %s %s",
					chalk.red("-"),
					chalk.yellow(name),
					chalk.gray(linkDir.replace(root, "."))
				);
			}
		}
	}
};

async function uninstall(pkg, options) {
	const pkgRoot = path.join(options.targetDir, "node_modules", pkg.name);
	const binPaths = await utils.packageBins(pkgRoot, options.binDir);
	await utils.rimraf(pkgRoot);
	const pkgFile = path.resolve(options.targetDir, "package.json");
	if (await utils.exists(pkgFile)) {
		await utils.pruneJSON(pkgFile, pkg.name);
	}
	const rootPrefix = options.workspaceRoot || options.root;
	options.console.log(
		"%s %s %s",
		chalk.red("-"),
		chalk.yellow(pkg.name),
		chalk.gray(pkgRoot.replace(rootPrefix, "."))
	);

	for (const target of binPaths) {
		await utils.rimraf(target);
		options.console.log(
			"%s %s %s",
			chalk.red("-"),
			chalk.yellow(pkg.name),
			chalk.gray(target.replace(rootPrefix, "."))
		);
	}
	return true;
}
