// 按扁平布局枚举可审批的实例, 提示需要重装的 Git 构建.
const path = require("node:path");
const fs = require("node:fs/promises");
const utils = require("../utils");
const allowScripts = require("../allow_scripts");

module.exports = require("../_core/cli/approve_scripts")({
	bin: "npd",
	version: require("../../package.json").version,
	utils,
	allowScripts,
	foreignConfig: require("../foreign_config"),
	help: require("./help"),
	review: require("./options").review,
	projectRoot: process.cwd,
	listInstalledWithScripts,
	report,
});

function report(targets, pending, root) {
	const rebuildNames = [
		...new Set(targets.filter(item => item.rebuild).map(item => item.name)),
	].join(" ");
	if (rebuildNames)
		console.log("run npd-x rebuild %s to run their install scripts now", rebuildNames);
	for (const item of targets.filter(item => item.build && pending.includes(item))) {
		console.log(
			"%s is built only when it is fetched from git, remove %s and run npd again to build it",
			item.displayName,
			path.relative(root, item.dir)
		);
	}
}

// 扫描 node_modules/.npd 下 _<name>@<version>@<name> 目录中带安装脚本(含 binding.gyp 隐式构建)与 git 构建脚本的包; scope 包多一层目录
async function listInstalledWithScripts(root) {
	const storeDir = utils.getPackagesDir(path.join(root, "node_modules"));
	let entries;
	try {
		entries = await fs.readdir(storeDir);
	} catch {
		return [];
	}
	const dirs = [];
	for (const entry of entries.sort()) {
		if (!entry.startsWith("_") || !entry.includes("@")) continue;
		const dir = path.join(storeDir, entry);
		if (await utils.exists(path.join(dir, "package.json"))) {
			dirs.push(dir);
		} else if (entry.startsWith("_@")) {
			for (const sub of await fs.readdir(dir).catch(() => [])) dirs.push(path.join(dir, sub));
		}
	}
	const result = [];
	for (const dir of dirs) {
		const pkg = await utils.readInstalled(dir);
		if (!pkg.name) continue;
		const identity = allowScripts.identityOfInstalled(pkg, dir);
		if (!identity) continue;
		const installScripts = await allowScripts.pendingScripts(pkg, dir);
		// git 依赖的构建与安装脚本按同一个键审核, 只有构建脚本的未放行 git 依赖同样出现在安装结束的提示里
		const builds = allowScripts.installedBuildScripts(pkg, identity);
		if (installScripts.length === 0 && builds.length === 0) continue;
		const { name, version } = utils.parsePackageStorePath(dir) || pkg;
		const owner = pkg._scriptsOwner ? ` (declared by ${pkg._scriptsOwner})` : "";
		result.push({
			name,
			displayName: `${name}@${version}${owner}`,
			scripts: [...new Set(installScripts.concat(builds))],
			identity,
			dir,
			rebuild: installScripts.length > 0,
			build: builds.length > 0,
		});
	}
	return result;
}
