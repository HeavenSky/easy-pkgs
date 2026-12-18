// 按隔离布局枚举可审批的实例, 提示需要重装的 Git 构建.
const path = require("node:path");
const fs = require("node:fs/promises");
const utils = require("../utils");
const allowScripts = require("../allow_scripts");

module.exports = require("../_core/cli/approve_scripts")({
	bin: "np",
	version: require("../../package.json").version,
	utils,
	allowScripts,
	foreignConfig: require("../foreign_config"),
	help: require("./help"),
	review: require("./options").review,
	projectRoot: async () => (await utils.resolveProjectRoot()).root,
	listInstalledWithScripts,
	report,
});

function report(targets) {
	// git 依赖的构建发生在获取时, rebuild 只重跑安装脚本; 删除 store 目录后重新安装才会克隆并构建
	const builds = targets.filter(item => item.identity.git && item.build);
	for (const item of builds) {
		console.log(
			"git dependency %s is built when fetched, remove %s and run np again to build it",
			item.name,
			path.relative(process.cwd(), item.storeDir) || "."
		);
	}
	const rebuildNames = [
		...new Set(
			targets.filter(item => !builds.includes(item) || item.install).map(item => item.name)
		),
	].join(" ");
	if (rebuildNames)
		console.log("run np-x rebuild %s to run their install scripts now", rebuildNames);
}

// 扫描 .np 中带安装脚本(含 binding.gyp 隐式构建)的包与需要构建的 git 依赖; workspace 项目的 .np 位于根目录
async function listInstalledWithScripts(root) {
	const storeRoot = path.join(root, "node_modules", utils.STORE_DIR);
	let entries;
	try {
		entries = await fs.readdir(storeRoot);
	} catch {
		return [];
	}
	const result = [];
	for (const entry of entries.sort()) {
		const at = entry.lastIndexOf("@");
		if (at <= 0) continue;
		const name = entry.slice(0, at).replace("+", "/");
		const dir = path.join(storeRoot, entry, "node_modules", name);
		const pkg = await utils.readInstalled(dir);
		if (!pkg.name) continue;
		const install = await allowScripts.pendingScripts(pkg, dir);
		const identity = allowScripts.identityOfInstalled(pkg, dir);
		if (!identity) continue;
		const build = allowScripts.installedBuildScripts(pkg, identity);
		const scripts = [...new Set([...install, ...build])];
		if (scripts.length === 0) continue;
		const owner = allowScripts.ownerOfInstalled(pkg);
		const storeVersion = entry.slice(at + 1);
		const { version, suffix } = utils.parseStoreVersion(storeVersion);
		const displayVersion = suffix?.startsWith("registry.") ? version : storeVersion;
		result.push({
			name,
			displayName: `${name}@${displayVersion}${owner ? ` (declared by ${owner})` : ""}`,
			scripts,
			identity,
			install: install.length > 0,
			build: build.length > 0,
			storeDir: path.join(storeRoot, entry),
		});
	}
	return result;
}
