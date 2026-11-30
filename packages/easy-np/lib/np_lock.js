// np-lock.json 的读写: 记录每个依赖声明(name@spec)解析出的 manifest, 下次安装原样复用
const path = require("node:path");
const fs = require("node:fs/promises");
const npa = require("npm-package-arg");
const utils = require("./utils");

const lockUrl = require("./lock_url");

// 文件名与 JSON 结构由 easy-np 和 easy-npd 共用, 改动时 MUST 同步修改另一个包, 否则切换工具时会读到不兼容的锁文件
const LOCKFILE_NAME = "np-lock.json";
const LOCKFILE_VERSION = 1;
// 已由其他包管理器锁定版本的项目不生成 np-lock.json, 避免两份锁文件互相矛盾
const FOREIGN_LOCKFILES = [
	"npm-shrinkwrap.json",
	"package-lock.json",
	"pnpm-lock.yaml",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
];

exports.LOCKFILE_NAME = LOCKFILE_NAME;

// 两个包的 keyOf 必须逐字相同, 否则共用的 np-lock.json 键对不上
function keyOf(name, spec) {
	lockUrl.assertDeclaration(spec);
	if (spec.startsWith("workspace:")) return null;
	const arg = npa(`${name}@${spec}`);
	if (arg.type === "alias") return npa(`${arg.subSpec.name}@${arg.subSpec.fetchSpec}`).raw;
	if (arg.type === "file" || arg.type === "directory") return null;
	return arg.raw;
}

exports.keyOf = keyOf;

exports.exists = root => utils.exists(path.join(root, LOCKFILE_NAME));

// 返回 root 下存在的其他包管理器锁文件名, 按 FOREIGN_LOCKFILES 顺序(npm-shrinkwrap.json 排在 package-lock.json 之前, 与 npm 读取优先级一致)
exports.foreignLockfiles = async root => {
	const found = [];
	for (const name of FOREIGN_LOCKFILES) {
		if (await utils.exists(path.join(root, name))) found.push(name);
	}
	return found;
};

// 返回 { 'name@spec': manifest }; 文件损坏或版本不支持时报错, 不静默回退为联网解析
exports.read = async root => {
	const file = path.join(root, LOCKFILE_NAME);
	let data;
	try {
		data = JSON.parse(await fs.readFile(file, "utf8"));
	} catch (err) {
		throw utils.userError(`Cannot read valid JSON from ${file}`, { cause: err });
	}
	if (
		data.lockfileVersion !== LOCKFILE_VERSION ||
		!data.packages ||
		typeof data.packages !== "object"
	) {
		throw utils.userError(
			`${file} lockfileVersion ${data.lockfileVersion} is not supported, expected ${LOCKFILE_VERSION}`
		);
	}
	for (const [key, entry] of Object.entries(data.packages)) {
		if (lockUrl.legacyEntryHasCredentials(key, entry)) {
			throw utils.userError(
				"np-lock.json contains legacy URL credentials. Move dependency authentication to source-specific configuration, remove the affected entries from your local lockfile, and regenerate it online. Rotate any previously shared credentials before reuse."
			);
		}
	}
	return data.packages;
};

exports.lookup = (tree, raw) => {
	lockUrl.assertDeclaration(raw);
	return Object.prototype.hasOwnProperty.call(tree, raw) ? tree[raw] : undefined;
};

// 内容不变时不写盘; 返回是否写入
exports.write = async (root, packages) => {
	const sorted = Object.create(null);
	for (const key of Object.keys(packages).sort()) {
		lockUrl.assertDeclaration(key);
		const entry = utils.omitPackage(packages[key]);
		lockUrl.assertManifest(entry, true);
		lockUrl.assertDeclaration(entry._resolved);
		if (entry.dist?.tarball && npa(key).registry) entry.dist = lockUrl.registryDist(entry.dist);
		else lockUrl.assertDeclaration(entry.dist?.tarball);
		if (lockUrl.legacyEntryHasCredentials(key, entry)) {
			throw utils.userError(
				"np-lock.json cannot store embedded URL credentials. Move authentication out of the lockfile sources."
			);
		}
		sorted[key] = entry;
	}
	const content = `${JSON.stringify({ lockfileVersion: LOCKFILE_VERSION, packages: sorted }, null, 2)}\n`;
	const file = path.join(root, LOCKFILE_NAME);
	const previous = await fs.readFile(file, "utf8").catch(() => null);
	if (previous === content) return false;
	await fs.writeFile(file, content);
	return true;
};
