// 通过当前布局的实体目录确定审批身份, 不采信归档内声明的包名.
const path = require("node:path");
const npa = require("npm-package-arg");
const utils = require("./utils");
Object.assign(
	exports,
	require("./_core/plan/scripts")(
		"np",
		utils,
		require("./np_config"),
		require("./foreign_config")
	)
);
exports.GIT_PREPARE_CHILD_ENV = "_NP_GIT_PREPARE_CHILD_";
exports.identityOfInstalled = (pkg, dir) => {
	const registry = storeIdentity(dir, true);
	if (registry) return registry;
	let type = specType(pkg._from);
	if (!type && typeof pkg._resolved === "string" && /^git[+:]/.test(pkg._resolved)) type = "git";
	if (type === "git" && pkg._resolved) return { git: pkg._resolved };
	if (type === "remote" && pkg._resolved) return { url: pkg._resolved };
	if (["file", "directory"].includes(type))
		return pkg._scriptsOwner ? identityOfKey(pkg._scriptsOwner) : null;
	return (
		storeIdentity(dir) || identityOfKey(pkg._from) || { name: pkg.name, version: pkg.version }
	);
};

// 不受信本地包的声明者键, 用于显示; 其他来源的包自带的 _scriptsOwner 不可信
exports.ownerOfInstalled = pkg =>
	["file", "directory"].includes(specType(pkg._from)) ? pkg._scriptsOwner || null : null;

function specType(spec) {
	try {
		return spec ? npa(spec).type : null;
	} catch {
		return null;
	}
}

function identityOfKey(key) {
	const type = specType(key);
	if (type === "git") return { git: key };
	if (type === "remote") return { url: key };
	if (type === "version") {
		const parsed = npa(key);
		return { name: parsed.name, version: parsed.fetchSpec };
	}
	return null;
}

// 必须与 utils.getPackageStorePath 的目录规则一致: <.np>/<name 中 / 换成 +>@<version>/node_modules/<name>;
// 带来源标识的目录装的是 git / url / 本地包, 不能当作 registry 身份
function storeIdentity(dir, explicit = false) {
	if (!dir) return null;
	const parts = path.resolve(dir).split(path.sep);
	const index = parts.lastIndexOf(utils.STORE_DIR);
	const entry = index >= 0 ? parts[index + 1] : "";
	const at = entry.lastIndexOf("@");
	if (at <= 0) return null;
	const { version, suffix } = utils.parseStoreVersion(entry.slice(at + 1));
	if (explicit && !suffix?.startsWith("registry.")) return null;
	if (suffix && !/^(?:registry|override)\./.test(suffix)) return null;
	return { name: entry.slice(0, at).replace("+", "/"), version };
}

// 判断一个依赖包的安装脚本能否执行; 没有脚本时返回 true; originType 为空时按已安装包的 package.json 还原来源
exports.allowPackage = async (realPkg, dir, originType, originSpec, displayName, options) => {
	const pending = await exports.pendingScripts(realPkg, dir);
	if (pending.length === 0) return true;
	const identity = originType
		? exports.identityOf(originType, realPkg, originSpec)
		: exports.identityOfInstalled(realPkg, dir);
	return exports.allow(options, identity, { displayName, name: realPkg.name, scripts: pending });
};
