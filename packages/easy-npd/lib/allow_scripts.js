// 通过当前布局的实体目录确定审批身份, 不采信归档内声明的包名.
const npa = require("npm-package-arg");
const utils = require("./utils");
Object.assign(
	exports,
	require("./_core/plan/scripts")(
		"npd",
		utils,
		require("./np_config"),
		require("./foreign_config")
	)
);
exports.identityOfInstalled = (pkg, dir) => {
	const stored = dir && utils.parsePackageStorePath(dir);
	if (stored?.source?.startsWith("registry."))
		return { name: stored.name, version: stored.version };
	let from = null;
	try {
		from = pkg._from ? npa(pkg._from) : null;
	} catch {
		from = null;
	}
	let type = from && from.type;
	if (!type && typeof pkg._resolved === "string" && /^git[+:]/.test(pkg._resolved)) type = "git";
	if (type === "git" && pkg._resolved) return { git: pkg._resolved };
	if (type === "remote" && pkg._resolved) return { url: pkg._resolved };
	if (type === "file" || type === "directory")
		return pkg._scriptsOwner ? identityOfKey(pkg._scriptsOwner) : null;
	if (stored) {
		if (stored.source && !stored.source.startsWith("registry.")) return null;
		return { name: stored.name, version: stored.version };
	}
	if (from && from.type === "version" && from.name)
		return { name: from.name, version: from.fetchSpec };
	return { name: pkg.name, version: pkg.version };
};

// keyOf 的逆运算
function identityOfKey(key) {
	let parsed;
	try {
		parsed = npa(key);
	} catch {
		return null;
	}
	if (parsed.type === "git") return { git: key };
	if (parsed.type === "remote") return { url: key };
	if (parsed.type === "version" && parsed.name)
		return { name: parsed.name, version: parsed.fetchSpec };
	return null;
}

// 判断一个依赖包的安装脚本能否执行; 没有脚本时返回 true; identity 为 null 时不受策略限制
exports.allowPackage = async (realPkg, dir, identity, displayName, options) => {
	const pending = await exports.pendingScripts(realPkg, dir);
	if (pending.length === 0) return true;
	return exports.allow(options, identity, { displayName, name: realPkg.name, scripts: pending });
};
